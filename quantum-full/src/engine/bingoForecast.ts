/**
 * BINGO18 — BỘ DỰ BÁO XÁC SUẤT (khoá trước, chấm sau).
 *
 * Mọi mô hình xuất "biên theo vị trí": ma trận 3×6, p[vị trí][số−1]. Ba vị trí coi là độc lập, nên
 * phân phối 216 kết cục có thứ tự = tích ba biên; từ đó suy ra chính xác 4 thị trường
 * (tổng 3–18, Lớn/Nhỏ/Hoà, từng số 1–6, bộ đôi/bộ ba). Kết quả lưu theo đúng thứ tự quay
 * (đã kiểm: ~25,9 % kỳ có d1≤d2≤d3, đúng 56/216 của dữ liệu không sắp xếp).
 *
 * Trạng thái đặc trưng cập nhật TĂNG DẦN theo mã kỳ, nên dự báo cho kỳ k chỉ dùng các kỳ < k (không rò rỉ).
 */
import type { BingoResult } from './bingo18';

export type Marginals = number[][];

export const FORECAST_MODELS = ['uniform', 'hot', 'cold', 'bayes', 'pooled', 'markov', 'ewma', 'tuned', 'ensemble'] as const;
export type ForecastModel = (typeof FORECAST_MODELS)[number];
export const CANDIDATE_MODELS = FORECAST_MODELS.filter((m) => m !== 'uniform');

export const HOT_WINDOW = 100;
export const EWMA_HALF_LIFE = 200;
export const TUNE_CANDIDATES = [25, 100, 400, 1600] as const;
const EWMA_FLOOR = 0.02;

export const FORECAST_MODEL_INFO: Record<ForecastModel, { name: string; description: string }> = {
  uniform: { name: 'Lý thuyết (đồng đều)', description: 'Mỗi số 1 đến 6 có xác suất 1/6 ở mỗi vị trí. Đây là mốc so sánh.' },
  hot: { name: 'Số nóng', description: `Tần suất theo vị trí trong ${HOT_WINDOW} kỳ gần nhất (làm trơn Laplace).` },
  cold: { name: 'Số lạnh', description: 'Ưu tiên số ít ra gần đây (giả thuyết "sắp về"; ngụy biện con bạc, giữ để đối chứng).' },
  bayes: { name: 'Bayes theo vị trí', description: 'Posterior Dirichlet theo toàn bộ lịch sử từng vị trí, prior đồng đều độ mạnh 60.' },
  pooled: { name: 'Bayes gộp 3 vị trí', description: 'Một phân phối chung cho cả 3 vị trí: bắt một mặt số lệch dù nằm ở vị trí nào.' },
  markov: { name: 'Markov bậc 1', description: 'P(số kỳ này | số cùng vị trí kỳ trước), học từ lịch sử.' },
  ewma: { name: `Trung bình mũ (nửa chu kỳ ${EWMA_HALF_LIFE})`, description: 'Tần suất có trọng số giảm dần theo thời gian, theo vị trí.' },
  tuned: { name: 'Trung bình mũ tự chỉnh', description: `Nửa chu kỳ được chọn lại mỗi đêm trong {${TUNE_CANDIDATES.join(', ')}} theo log-loss walk-forward trên dữ liệu đã qua.` },
  ensemble: { name: 'Tổ hợp', description: 'Trung bình biên của Số nóng, Bayes, Bayes gộp, Markov, Trung bình mũ.' },
};

const UNIFORM_ROW = [1 / 6, 1 / 6, 1 / 6, 1 / 6, 1 / 6, 1 / 6];
export const uniformMarginals = (): Marginals => [UNIFORM_ROW.slice(), UNIFORM_ROW.slice(), UNIFORM_ROW.slice()];
const lambda = (halfLife: number) => 1 - Math.pow(2, -1 / halfLife);

export interface FeatureState {
  lastCode: string | null;
  n: number;
  /** Đếm toàn lịch sử [vị trí*6 + số−1]. */
  pos: number[];
  /** Kết quả trong cửa sổ "nóng" (cũ → mới). */
  ring: number[][];
  hot: number[];
  /** Chuyển trạng thái theo vị trí [vị trí*36 + trước*6 + sau]. */
  trans: number[];
  prev: number[] | null;
  ewma: number[];
  tuned: { halfLife: number; version: string; p: number[] };
}

export function emptyState(tunedHalfLife: number = EWMA_HALF_LIFE): FeatureState {
  return {
    lastCode: null,
    n: 0,
    pos: new Array(18).fill(0),
    ring: [],
    hot: new Array(18).fill(0),
    trans: new Array(108).fill(0),
    prev: null,
    ewma: new Array(18).fill(1 / 6),
    tuned: { halfLife: tunedHalfLife, version: `ewma-h${tunedHalfLife}`, p: new Array(18).fill(1 / 6) },
  };
}

/** Cập nhật trạng thái với kết quả kỳ `code` (gọi theo thứ tự mã kỳ tăng dần). */
export function updateState(s: FeatureState, code: string, r: BingoResult | number[]): void {
  const le = lambda(EWMA_HALF_LIFE);
  const lt = lambda(s.tuned.halfLife);
  for (let p = 0; p < 3; p++) {
    const x = r[p] - 1;
    s.pos[p * 6 + x]++;
    s.hot[p * 6 + x]++;
    if (s.prev) s.trans[p * 36 + (s.prev[p] - 1) * 6 + x]++;
    for (let k = 0; k < 6; k++) {
      s.ewma[p * 6 + k] = (1 - le) * s.ewma[p * 6 + k] + (k === x ? le : 0);
      s.tuned.p[p * 6 + k] = (1 - lt) * s.tuned.p[p * 6 + k] + (k === x ? lt : 0);
    }
  }
  s.ring.push([r[0], r[1], r[2]]);
  if (s.ring.length > HOT_WINDOW) {
    const old = s.ring.shift()!;
    for (let p = 0; p < 3; p++) s.hot[p * 6 + old[p] - 1]--;
  }
  s.prev = [r[0], r[1], r[2]];
  s.lastCode = code;
  s.n++;
}

const rowsOf = (v: number[]): Marginals => [v.slice(0, 6), v.slice(6, 12), v.slice(12, 18)];
const normRow = (row: number[]) => {
  const t = row.reduce((a, b) => a + b, 0);
  return row.map((x) => x / t);
};
const floorMix = (row: number[]) => normRow(row).map((x) => (1 - EWMA_FLOOR) * x + EWMA_FLOOR / 6);

/** Biên dự báo của mọi mô hình cho kỳ kế tiếp (chỉ dùng trạng thái hiện có). */
export function modelForecasts(s: FeatureState): Record<ForecastModel, Marginals> {
  const W = s.ring.length;
  const hot = rowsOf(s.hot).map((row) => row.map((x) => (x + 1) / (W + 6)));
  const cold = hot.map((row) => normRow(row.map((x) => Math.max(0.01, 2 / 6 - x))));
  const bayes = rowsOf(s.pos).map((row) => row.map((x) => (x + 10) / (s.n + 60)));
  const faceTotals = [0, 1, 2, 3, 4, 5].map((k) => s.pos[k] + s.pos[6 + k] + s.pos[12 + k]);
  const pooledRow = faceTotals.map((x) => (x + 30) / (3 * s.n + 180));
  const pooled = [pooledRow.slice(), pooledRow.slice(), pooledRow.slice()];
  const markov = [0, 1, 2].map((p) => {
    if (!s.prev) return UNIFORM_ROW.slice();
    const base = p * 36 + (s.prev[p] - 1) * 6;
    const row = s.trans.slice(base, base + 6);
    const rs = row.reduce((a, b) => a + b, 0);
    return row.map((x) => (x + 1) / (rs + 6));
  });
  const ewma = rowsOf(s.ewma).map(floorMix);
  const tuned = rowsOf(s.tuned.p).map(floorMix);
  const parts = [hot, bayes, pooled, markov, ewma];
  const ensemble = [0, 1, 2].map((p) => [0, 1, 2, 3, 4, 5].map((k) => parts.reduce((a, m) => a + m[p][k], 0) / parts.length));
  return { uniform: uniformMarginals(), hot, cold, bayes, pooled, markov, ewma, tuned, ensemble };
}

/** Phiên bản mô hình (đổi khi siêu tham số đổi). */
export function modelVersion(m: ForecastModel, s: FeatureState): string {
  return m === 'tuned' ? s.tuned.version : `${m}-v1`;
}

/** ln(p_mô hình(x) / p_lý thuyết(x)) cho kết quả có thứ tự x: > 0 là mô hình đoán tốt hơn đồng đều ở kỳ này. */
export function gainOf(m: Marginals, r: BingoResult | number[]): number {
  return Math.log(6 * m[0][r[0] - 1]) + Math.log(6 * m[1][r[1] - 1]) + Math.log(6 * m[2][r[2] - 1]);
}

/** Phân phối 216 kết cục có thứ tự, chỉ số (a−1)*36 + (b−1)*6 + (c−1). */
export function dist216(m: Marginals): Float64Array {
  const d = new Float64Array(216);
  for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) for (let c = 0; c < 6; c++) d[a * 36 + b * 6 + c] = m[0][a] * m[1][b] * m[2][c];
  return d;
}

export interface Markets {
  /** P(tổng = 3 … 18), 16 phần tử. */
  sum: number[];
  bsd: { big: number; small: number; draw: number };
  /** Từng số: P(xuất hiện ≥ 1 lần) và P(đúng 0/1/2/3 lần). */
  faces: { face: number; any: number; exact: number[] }[];
  /** P(đúng hai số trùng), P(bộ ba bất kỳ), P(bộ ba từng số). */
  pair: number;
  anyTriple: number;
  triples: number[];
}

export function marketsOf(m: Marginals): Markets {
  const d = dist216(m);
  const sum = new Array(16).fill(0);
  const exact = Array.from({ length: 6 }, () => [0, 0, 0, 0]);
  let pair = 0;
  let anyTriple = 0;
  const triples = new Array(6).fill(0);
  for (let a = 0; a < 6; a++)
    for (let b = 0; b < 6; b++)
      for (let c = 0; c < 6; c++) {
        const p = d[a * 36 + b * 6 + c];
        sum[a + b + c] += p;
        for (let k = 0; k < 6; k++) exact[k][(a === k ? 1 : 0) + (b === k ? 1 : 0) + (c === k ? 1 : 0)] += p;
        if (a === b && b === c) {
          anyTriple += p;
          triples[a] += p;
        } else if (a === b || b === c || a === c) pair += p;
      }
  const big = sum.slice(9).reduce((x, y) => x + y, 0); // tổng 12–18
  const small = sum.slice(0, 7).reduce((x, y) => x + y, 0); // tổng 3–9
  return {
    sum,
    bsd: { big, small, draw: 1 - big - small },
    faces: exact.map((e, k) => ({ face: k + 1, any: 1 - e[0], exact: e })),
    pair,
    anyTriple,
    triples,
  };
}

export const THEORY_MARKETS: Markets = marketsOf(uniformMarginals());

export interface ForecastScore {
  /** ln(p_mô hình / p_lý thuyết) của kết quả thật. */
  gain: number;
  /** Brier 3 lớp Lớn/Nhỏ/Hoà. */
  brierBsd: number;
  /** Ranked probability score của tổng (16 lớp, chuẩn hoá về [0, 1]). */
  rpsSum: number;
  /** Brier trung bình 6 số cho sự kiện "xuất hiện ≥ 1 lần". */
  brierFaces: number;
  /** Brier của sự kiện "có ít nhất một cặp trùng" (bộ đôi hoặc bộ ba). */
  brierPair: number;
  /** P(Lớn) mô hình đưa ra và kỳ đó có Lớn không (cho biểu đồ hiệu chỉnh). */
  pBig: number;
  big: boolean;
}

export function scoreForecast(m: Marginals, r: BingoResult | number[]): ForecastScore {
  const mk = marketsOf(m);
  const t = r[0] + r[1] + r[2];
  const yBig = t >= 12 ? 1 : 0;
  const ySmall = t <= 9 ? 1 : 0;
  const yDraw = 1 - yBig - ySmall;
  const brierBsd = (mk.bsd.big - yBig) ** 2 + (mk.bsd.small - ySmall) ** 2 + (mk.bsd.draw - yDraw) ** 2;
  let cdf = 0;
  let rps = 0;
  for (let i = 0; i < 15; i++) {
    cdf += mk.sum[i];
    rps += (cdf - (t - 3 <= i ? 1 : 0)) ** 2;
  }
  const brierFaces = mk.faces.reduce((s, f) => s + (f.any - (r.includes(f.face) ? 1 : 0)) ** 2, 0) / 6;
  const hasPair = r[0] === r[1] || r[1] === r[2] || r[0] === r[2] ? 1 : 0;
  const brierPair = (mk.pair + mk.anyTriple - hasPair) ** 2;
  return { gain: gainOf(m, r), brierBsd, rpsSum: rps / 15, brierFaces, brierPair, pBig: mk.bsd.big, big: yBig === 1 };
}

/** Làm tròn biên để lưu (9 chữ số thập phân). Khi chấm luôn chuẩn hoá lại từng hàng bằng `normalizeMarginals`. */
export function compactMarginals(m: Marginals): Marginals {
  return m.map((row) => row.map((x) => Math.round(x * 1e9) / 1e9));
}

/** Chuẩn hoá từng hàng về tổng 1 (khử sai số làm tròn khi lưu: lý thuyết đọc lại vẫn đúng 1/6). */
export function normalizeMarginals(m: Marginals): Marginals {
  return m.map(normRow);
}

/**
 * Chọn nửa chu kỳ EWMA bằng log-loss walk-forward (mỗi kỳ chỉ dự báo từ các kỳ trước).
 * Chỉ dùng dữ liệu đã qua nên dự báo sau khi chỉnh vẫn "khoá trước" hợp lệ.
 */
export function tuneHalfLife(results: (BingoResult | number[])[], candidates: readonly number[] = TUNE_CANDIDATES, warmup = 200): { halfLife: number; gains: Record<number, number>; draws: number } {
  const state = candidates.map(() => new Array(18).fill(1 / 6));
  const lam = candidates.map(lambda);
  const total = candidates.map(() => 0);
  let scored = 0;
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (i >= warmup) {
      scored++;
      candidates.forEach((_, c) => {
        const m = rowsOf(state[c]).map(floorMix);
        total[c] += gainOf(m, r);
      });
    }
    candidates.forEach((_, c) => {
      for (let p = 0; p < 3; p++)
        for (let k = 0; k < 6; k++) state[c][p * 6 + k] = (1 - lam[c]) * state[c][p * 6 + k] + (k === r[p] - 1 ? lam[c] : 0);
    });
  }
  let best = 0;
  for (let c = 1; c < candidates.length; c++) if (total[c] > total[best]) best = c;
  return { halfLife: scored ? candidates[best] : EWMA_HALF_LIFE, gains: Object.fromEntries(candidates.map((h, c) => [h, scored ? total[c] / scored : 0])), draws: scored };
}

/** Dựng lại trạng thái từ toàn bộ lịch sử (sắp theo mã kỳ tăng dần), có chỉnh siêu tham số. */
export function rebuildState(rows: { code: string; result: number[] }[]): { state: FeatureState; tuning: ReturnType<typeof tuneHalfLife> } {
  const tuning = tuneHalfLife(rows.map((r) => r.result));
  const s = emptyState(tuning.halfLife);
  for (const r of rows) updateState(s, r.code, r.result);
  return { state: s, tuning };
}

export interface HistoryAggregates {
  n: number;
  /** Đếm [vị trí*6 + số−1] trên toàn lịch sử. */
  pos: number[];
  /** Chuyển trạng thái [vị trí*36 + trước*6 + sau] giữa các kỳ liên tiếp theo mã kỳ. */
  trans: number[];
}

/**
 * Dựng lại trạng thái mà không phải duyệt tuần tự toàn bộ lịch sử: đếm toàn cục lấy từ truy vấn tổng hợp,
 * phần phụ thuộc thứ tự (EWMA, cửa sổ nóng, kỳ trước) lấy từ `tail` = các kỳ gần nhất (EWMA nửa chu kỳ ≤ 1.600
 * nên 20.000 kỳ cuối đủ chính xác tới ~2⁻¹²). Siêu tham số chỉnh trên `tail`.
 */
export function rebuildFromAggregates(agg: HistoryAggregates, tail: { code: string; result: number[] }[]): { state: FeatureState; tuning: ReturnType<typeof tuneHalfLife> } {
  const { state, tuning } = rebuildState(tail);
  state.n = agg.n;
  state.pos = agg.pos.slice();
  state.trans = agg.trans.slice();
  return { state, tuning };
}

/** Tần suất thực tế của một tập kết quả, cùng dạng với thị trường dự báo (để so với lý thuyết). */
export function empiricalMarkets(results: (BingoResult | number[])[]): Markets {
  const n = results.length || 1;
  const sum = new Array(16).fill(0);
  const exact = Array.from({ length: 6 }, () => [0, 0, 0, 0]);
  let pair = 0;
  let anyTriple = 0;
  const triples = new Array(6).fill(0);
  for (const r of results) {
    sum[r[0] + r[1] + r[2] - 3]++;
    for (let k = 1; k <= 6; k++) exact[k - 1][r.filter((x) => x === k).length]++;
    if (r[0] === r[1] && r[1] === r[2]) {
      anyTriple++;
      triples[r[0] - 1]++;
    } else if (r[0] === r[1] || r[1] === r[2] || r[0] === r[2]) pair++;
  }
  const f = (x: number) => x / n;
  const sumP = sum.map(f);
  const big = sumP.slice(9).reduce((x, y) => x + y, 0);
  const small = sumP.slice(0, 7).reduce((x, y) => x + y, 0);
  return {
    sum: sumP,
    bsd: { big, small, draw: results.length ? 1 - big - small : 0 },
    faces: exact.map((e, k) => ({ face: k + 1, any: f(results.length - e[0]), exact: e.map(f) })),
    pair: f(pair),
    anyTriple: f(anyTriple),
    triples: triples.map(f),
  };
}
