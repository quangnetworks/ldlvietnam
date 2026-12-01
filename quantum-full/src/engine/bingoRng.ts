/**
 * BINGO18 — GIÁM SÁT RNG.
 * Trên hai cửa sổ trượt (500 và 5.000 kỳ gần nhất): tần suất từng số, độc lập vị trí × số, phân phối tổng,
 * runs test (tổng ≥ 11 so với ≤ 10, xác suất đúng 1/2), tự tương quan bậc 1–5 của tổng, CUSUM từng số.
 * Kiểm soát FDR (Benjamini–Hochberg) trên cả họ kiểm định; báo động khi q < 0,01.
 */
import type { BingoResult } from './bingo18';
import { exactSumCounts } from './bingo18';
import { chiSquareSurvival, normalCdf, twoSidedP } from './distributions';

export const RNG_WINDOWS = [500, 5000] as const;
export const RNG_ALARM_Q = 0.01;

export interface RngTest {
  window: number;
  key: string;
  name: string;
  statistic: number;
  pValue: number;
  qValue: number;
  alarm: boolean;
}

export interface RngReport {
  draws: number;
  tests: RngTest[];
  alarms: RngTest[];
  verdict: 'insufficient' | 'ok' | 'alarm';
  headline: string;
}

function chi(observed: number[], expected: number[]): number {
  return observed.reduce((s, o, i) => s + (o - expected[i]) ** 2 / expected[i], 0);
}

function windowTests(rs: (BingoResult | number[])[]): Omit<RngTest, 'window' | 'qValue' | 'alarm'>[] {
  const n = rs.length;
  const out: Omit<RngTest, 'window' | 'qValue' | 'alarm'>[] = [];
  // 1) Tần suất từng số (gộp 3 vị trí): df 5.
  const faces = [0, 0, 0, 0, 0, 0];
  const posFace = new Array(18).fill(0);
  for (const r of rs)
    for (let p = 0; p < 3; p++) {
      faces[r[p] - 1]++;
      posFace[p * 6 + r[p] - 1]++;
    }
  const fx = chi(faces, faces.map(() => (3 * n) / 6));
  out.push({ key: 'faces', name: 'Tần suất từng số (chi-square, df 5)', statistic: fx, pValue: chiSquareSurvival(fx, 5) });
  // 2) Đồng đều theo từng vị trí (vị trí × số so với 1/6): df 15.
  const px = chi(posFace, posFace.map(() => n / 6));
  out.push({ key: 'positions', name: 'Từng vị trí × số (chi-square, df 15)', statistic: px, pValue: chiSquareSurvival(px, 15) });
  // 3) Phân phối tổng, gộp đuôi 3–5 và 16–18 để kỳ vọng ≥ 5.
  const exact = exactSumCounts();
  const bins = [[3, 4, 5], ...Array.from({ length: 10 }, (_, i) => [i + 6]), [16, 17, 18]];
  const sums = rs.map((r) => r[0] + r[1] + r[2]);
  const obs = bins.map((b) => sums.filter((s) => b.includes(s)).length);
  const exp = bins.map((b) => (n * b.reduce((s, t) => s + exact[t], 0)) / 216);
  const sx = chi(obs, exp);
  out.push({ key: 'sums', name: 'Phân phối tổng (chi-square, df 11)', statistic: sx, pValue: chiSquareSurvival(sx, bins.length - 1) });
  // 4) Runs test: tổng ≥ 11 (Cao) và ≤ 10 (Thấp), mỗi bên đúng 108/216.
  const hi = sums.map((s) => s >= 11);
  const n1 = hi.filter(Boolean).length;
  const n2 = n - n1;
  let runs = n ? 1 : 0;
  for (let i = 1; i < n; i++) if (hi[i] !== hi[i - 1]) runs++;
  const mu = (2 * n1 * n2) / n + 1;
  const varR = (2 * n1 * n2 * (2 * n1 * n2 - n)) / (n * n * (n - 1));
  const zr = varR > 0 ? (runs - mu) / Math.sqrt(varR) : 0;
  out.push({ key: 'runs', name: 'Chuỗi Cao/Thấp (runs test)', statistic: zr, pValue: twoSidedP(zr) });
  // 5) Tự tương quan bậc 1–5 của tổng.
  const m = sums.reduce((a, b) => a + b, 0) / n;
  const den = sums.reduce((s, x) => s + (x - m) ** 2, 0);
  for (let lag = 1; lag <= 5; lag++) {
    let num = 0;
    for (let i = lag; i < n; i++) num += (sums[i] - m) * (sums[i - lag] - m);
    const r = den ? num / den : 0;
    const z = r * Math.sqrt(n);
    out.push({ key: `acf${lag}`, name: `Tự tương quan tổng, bậc ${lag}`, statistic: r, pValue: twoSidedP(z) });
  }
  // 6) CUSUM từng số: độ lệch tích luỹ lớn nhất của số lần xuất hiện so với kỳ vọng 0,5/kỳ.
  const sd = Math.sqrt(3 * (1 / 6) * (5 / 6));
  for (let k = 1; k <= 6; k++) {
    let s = 0;
    let maxAbs = 0;
    for (const r of rs) {
      s += (r[0] === k ? 1 : 0) + (r[1] === k ? 1 : 0) + (r[2] === k ? 1 : 0) - 0.5;
      maxAbs = Math.max(maxAbs, Math.abs(s));
    }
    const d = maxAbs / (sd * Math.sqrt(n));
    out.push({ key: `cusum${k}`, name: `CUSUM số ${k}`, statistic: d, pValue: Math.min(1, 4 * (1 - normalCdf(d))) });
  }
  return out;
}

/** Benjamini–Hochberg: q-value cho từng p (giữ thứ tự đầu vào). */
export function bhQValues(p: number[]): number[] {
  const idx = p.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const q = new Array<number>(p.length);
  let min = 1;
  for (let r = idx.length - 1; r >= 0; r--) {
    min = Math.min(min, (idx[r][0] * idx.length) / (r + 1));
    q[idx[r][1]] = min;
  }
  return q;
}

/** `results` sắp từ cũ đến mới. */
export function rngMonitor(results: (BingoResult | number[])[]): RngReport {
  const raw: Omit<RngTest, 'qValue' | 'alarm'>[] = [];
  for (const w of RNG_WINDOWS) {
    if (results.length < w) continue;
    for (const t of windowTests(results.slice(-w))) raw.push({ ...t, window: w });
  }
  if (!raw.length) return { draws: results.length, tests: [], alarms: [], verdict: 'insufficient', headline: `Cần ít nhất ${RNG_WINDOWS[0]} kỳ để giám sát RNG (hiện có ${results.length}).` };
  const q = bhQValues(raw.map((t) => t.pValue));
  const tests = raw.map((t, i) => ({ ...t, qValue: q[i], alarm: q[i] < RNG_ALARM_Q }));
  const alarms = tests.filter((t) => t.alarm);
  return {
    draws: results.length,
    tests,
    alarms,
    verdict: alarms.length ? 'alarm' : 'ok',
    headline: alarms.length
      ? `${alarms.length} kiểm định báo bất thường sau hiệu chỉnh FDR. Kiểm tra dữ liệu (thiếu kỳ, nhập sai) trước khi tin là RNG lệch.`
      : `${tests.length} kiểm định trên ${RNG_WINDOWS.filter((w) => results.length >= w).map((w) => w.toLocaleString('vi-VN')).join(' và ')} kỳ gần nhất: không có dấu hiệu lệch khỏi 3 số độc lập, đồng khả năng.`,
  };
}
