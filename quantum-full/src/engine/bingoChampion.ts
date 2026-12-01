/**
 * BINGO18 — CHẤM ĐIỂM, LÊN NGÔI VÀ BỊ HẠ.
 *
 * Kiểm định "mô hình tốt hơn ngẫu nhiên đồng đều" phải chịu được việc xem kết quả SAU MỖI KỲ (kiểm tra liên tục).
 * z-test hay Benjamini–Hochberg lặp lại mỗi kỳ sẽ thổi phồng tỷ lệ báo sai. Vì vậy dùng e-value:
 *   E_n = Π p_mô_hình(x_t) / p_đồng_đều(x_t) = exp(Σ gain_t).
 * Nếu kết quả thật sự đồng đều và dự báo được khoá trước (dự báo kỳ t chỉ dùng dữ liệu < t), E_n là martingale
 * không âm với kỳ vọng 1, nên theo bất đẳng thức Ville: P(tồn tại n: E_n ≥ 1/α) ≤ α, bất kể xem bao nhiêu lần.
 * Với K mô hình ứng viên, ngưỡng Bonferroni là K/α.
 *
 * Lên ngôi khi đủ cả ba: ≥ 2.000 kỳ đã chấm; ln E ≥ ln(K/α) với α = 0,01; gain trung bình 1.000 kỳ gần nhất > 0.
 * Bị hạ theo CUSUM của Page trên tỷ số hợp lý (phát hiện chuyển từ "mô hình đúng" sang "đồng đều"):
 * S = max(0, S − gain), báo động khi S ≥ ln(10⁴). Khi mô hình vẫn đúng, thời gian trung bình tới báo động sai
 * ≥ 10⁴ kỳ. Bị hạ thì xoá bằng chứng cũ: phải tích luỹ lại từ đầu.
 */
import type { BingoResult } from './bingo18';
import { normalCdf } from './distributions';
import { CANDIDATE_MODELS, FORECAST_MODELS, emptyState, modelForecasts, scoreForecast, gainOf, updateState, type ForecastModel, type ForecastScore, type Marginals } from './bingoForecast';

export const PROMOTION = { minDraws: 2000, alpha: 0.01, recentWindow: 1000, demoteLogThreshold: Math.log(10_000) } as const;
export const PROMOTE_LOG_THRESHOLD = Math.log(CANDIDATE_MODELS.length / PROMOTION.alpha);
const CALIB_BINS = 10;

export interface ModelBoard {
  n: number;
  sumGain: number;
  sumGain2: number;
  recent: number[];
  status: 'challenger' | 'champion';
  promotedAt: string | null;
  promoMean: number;
  cusum: number;
  resets: number;
  brierBsd: number;
  rpsSum: number;
  brierFaces: number;
  brierPair: number;
  calib: { p: number[]; y: number[]; n: number[] };
}

export interface BoardEvent {
  at: string;
  model: ForecastModel;
  kind: 'promote' | 'demote';
  detail: string;
}

export interface Board {
  models: Record<ForecastModel, ModelBoard>;
  champion: ForecastModel | null;
  scored: number;
  voided: number;
  events: BoardEvent[];
}

const emptyModel = (): ModelBoard => ({
  n: 0,
  sumGain: 0,
  sumGain2: 0,
  recent: [],
  status: 'challenger',
  promotedAt: null,
  promoMean: 0,
  cusum: 0,
  resets: 0,
  brierBsd: 0,
  rpsSum: 0,
  brierFaces: 0,
  brierPair: 0,
  calib: { p: new Array(CALIB_BINS).fill(0), y: new Array(CALIB_BINS).fill(0), n: new Array(CALIB_BINS).fill(0) },
});

export function emptyBoard(): Board {
  return { models: Object.fromEntries(FORECAST_MODELS.map((m) => [m, emptyModel()])) as Record<ForecastModel, ModelBoard>, champion: null, scored: 0, voided: 0, events: [] };
}

/** Bổ sung mô hình mới (nếu danh sách mô hình đổi giữa các phiên bản). */
export function normalizeBoard(b: Board): Board {
  for (const m of FORECAST_MODELS) if (!b.models[m]) b.models[m] = emptyModel();
  return b;
}

const r5 = (x: number) => Math.round(x * 1e5) / 1e5;

function resetEvidence(mb: ModelBoard): void {
  mb.n = 0;
  mb.sumGain = 0;
  mb.sumGain2 = 0;
  mb.recent = [];
  mb.resets++;
}

/** Ghi điểm của một kỳ cho mọi mô hình rồi xét lên ngôi / bị hạ. `lite` bỏ các thước đo phụ (dùng cho mô phỏng). */
export function recordScores(board: Board, scores: Partial<Record<ForecastModel, ForecastScore | { gain: number }>>, at: string): BoardEvent[] {
  board.scored++;
  for (const m of FORECAST_MODELS) {
    const s = scores[m];
    if (!s) continue;
    const mb = board.models[m];
    mb.n++;
    mb.sumGain += s.gain;
    mb.sumGain2 += s.gain * s.gain;
    mb.recent.push(r5(s.gain));
    if (mb.recent.length > PROMOTION.recentWindow) mb.recent.shift();
    if ('brierBsd' in s) {
      mb.brierBsd += s.brierBsd;
      mb.rpsSum += s.rpsSum;
      mb.brierFaces += s.brierFaces;
      mb.brierPair += s.brierPair;
      const bin = Math.min(CALIB_BINS - 1, Math.floor(s.pBig * CALIB_BINS));
      mb.calib.p[bin] += s.pBig;
      mb.calib.y[bin] += s.big ? 1 : 0;
      mb.calib.n[bin]++;
    }
    if (mb.status === 'champion') mb.cusum = Math.max(0, mb.cusum - s.gain);
  }
  return evaluate(board, at);
}

function evaluate(board: Board, at: string): BoardEvent[] {
  const events: BoardEvent[] = [];
  const ch = board.champion;
  if (ch) {
    const mb = board.models[ch];
    if (mb.cusum >= PROMOTION.demoteLogThreshold) {
      mb.status = 'challenger';
      mb.promotedAt = null;
      mb.cusum = 0;
      resetEvidence(mb);
      board.champion = null;
      events.push({ at, model: ch, kind: 'demote', detail: 'CUSUM báo động: lợi thế đã mất, quay về xác suất lý thuyết; bằng chứng phải tích luỹ lại từ đầu.' });
    }
  }
  if (!board.champion) {
    let best: ForecastModel | null = null;
    for (const m of CANDIDATE_MODELS) {
      const mb = board.models[m];
      const recentMean = mb.recent.length ? mb.recent.reduce((a, b) => a + b, 0) / mb.recent.length : 0;
      if (mb.n >= PROMOTION.minDraws && mb.sumGain >= PROMOTE_LOG_THRESHOLD && recentMean > 0 && (!best || mb.sumGain > board.models[best].sumGain)) best = m;
    }
    if (best) {
      const mb = board.models[best];
      mb.status = 'champion';
      mb.promotedAt = at;
      mb.promoMean = mb.sumGain / mb.n;
      mb.cusum = 0;
      board.champion = best;
      events.push({ at, model: best, kind: 'promote', detail: `ln E = ${mb.sumGain.toLocaleString('vi-VN', { maximumFractionDigits: 2 })} ≥ ${PROMOTE_LOG_THRESHOLD.toLocaleString('vi-VN', { maximumFractionDigits: 2 })} sau ${mb.n.toLocaleString('vi-VN')} kỳ khoá trước.` });
    }
  }
  if (events.length) board.events = [...events, ...board.events].slice(0, 50);
  return events;
}

export interface LeaderRow {
  model: ForecastModel;
  status: 'challenger' | 'champion';
  draws: number;
  /** Gain trung bình mỗi kỳ (nats; > 0 là tốt hơn lý thuyết). */
  meanGain: number;
  ci95: { low: number; high: number };
  /** ln E (bằng chứng tích luỹ, chịu được kiểm tra liên tục). */
  logE: number;
  /** Phần trăm đường tới ngưỡng lên ngôi (0–100, chỉ để hiển thị). */
  progress: number;
  /** Mô tả: z và p một phía (KHÔNG dùng để quyết định, vì không chịu được kiểm tra liên tục). */
  z: number;
  pOneSided: number;
  recentMean: number;
  recentDraws: number;
  brierBsd: number | null;
  rpsSum: number | null;
  brierFaces: number | null;
  brierPair: number | null;
  resets: number;
}

export function leaderboard(board: Board): LeaderRow[] {
  return FORECAST_MODELS.map((m) => {
    const mb = board.models[m];
    const mean = mb.n ? mb.sumGain / mb.n : 0;
    const variance = mb.n > 1 ? Math.max(0, (mb.sumGain2 - mb.n * mean * mean) / (mb.n - 1)) : 0;
    const se = mb.n > 1 ? Math.sqrt(variance / mb.n) : 0;
    const z = se > 0 ? mean / se : 0;
    const recentMean = mb.recent.length ? mb.recent.reduce((a, b) => a + b, 0) / mb.recent.length : 0;
    const scoredQ = mb.calib.n.reduce((a, b) => a + b, 0);
    return {
      model: m,
      status: mb.status,
      draws: mb.n,
      meanGain: mean,
      ci95: { low: mean - 1.96 * se, high: mean + 1.96 * se },
      logE: mb.sumGain,
      progress: m === 'uniform' ? 0 : Math.max(0, Math.min(100, (100 * mb.sumGain) / PROMOTE_LOG_THRESHOLD)),
      z,
      pOneSided: se > 0 ? 1 - normalCdf(z) : 1,
      recentMean,
      recentDraws: mb.recent.length,
      brierBsd: scoredQ ? mb.brierBsd / scoredQ : null,
      rpsSum: scoredQ ? mb.rpsSum / scoredQ : null,
      brierFaces: scoredQ ? mb.brierFaces / scoredQ : null,
      brierPair: scoredQ ? mb.brierPair / scoredQ : null,
      resets: mb.resets,
    };
  }).sort((a, b) => (a.model === 'uniform' ? 1 : b.model === 'uniform' ? -1 : b.logE - a.logE));
}

export interface CalibrationPoint {
  bin: number;
  predicted: number;
  observed: number;
  n: number;
}

export function calibration(board: Board, model: ForecastModel): CalibrationPoint[] {
  const c = board.models[model].calib;
  return c.n.map((n, i) => ({ bin: i, predicted: n ? c.p[i] / n : (i + 0.5) / CALIB_BINS, observed: n ? c.y[i] / n : 0, n })).filter((x) => x.n > 0);
}

/**
 * Phát lại toàn bộ quy trình khoá trước → chấm → lên ngôi trên một chuỗi kết quả (mô phỏng, kiểm thử).
 * `full` tính đủ thước đo thị trường (chậm hơn); mặc định chỉ tính gain (đủ cho quyết định lên ngôi).
 */
export function replay(results: (BingoResult | number[])[], opts: { full?: boolean; tunedHalfLife?: number } = {}): { board: Board; events: BoardEvent[] } {
  const state = emptyState(opts.tunedHalfLife);
  const board = emptyBoard();
  const events: BoardEvent[] = [];
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (i > 0) {
      const f = modelForecasts(state);
      const scores: Partial<Record<ForecastModel, ForecastScore | { gain: number }>> = {};
      for (const m of FORECAST_MODELS) scores[m] = opts.full ? scoreForecast(f[m] as Marginals, r) : { gain: gainOf(f[m] as Marginals, r) };
      events.push(...recordScores(board, scores, String(i)));
    }
    updateState(state, String(i), r);
  }
  return { board, events };
}
