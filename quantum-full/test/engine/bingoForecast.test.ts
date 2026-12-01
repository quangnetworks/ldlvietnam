import { describe, expect, it } from 'vitest';
import { exactSumCounts } from '../../src/engine/bingo18';
import { createRng } from '../../src/engine/rng';
import { CANDIDATE_MODELS, FORECAST_MODELS, THEORY_MARKETS, compactMarginals, emptyState, empiricalMarkets, gainOf, marketsOf, modelForecasts, rebuildState, scoreForecast, tuneHalfLife, uniformMarginals, updateState } from '../../src/engine/bingoForecast';
import { PROMOTE_LOG_THRESHOLD, calibration, emptyBoard, leaderboard, recordScores, replay } from '../../src/engine/bingoChampion';
import { bhQValues, rngMonitor } from '../../src/engine/bingoRng';

const uniformDraws = (n: number, seed: string) => {
  const rng = createRng(seed);
  return Array.from({ length: n }, () => [rng.int(1, 6), rng.int(1, 6), rng.int(1, 6)]);
};
/** Xúc xắc lệch: số 6 có xác suất `p6`, 5 số còn lại chia đều phần còn lại. */
const biasedDraws = (n: number, seed: string, p6 = 0.2) => {
  const rng = createRng(seed);
  const face = () => {
    const u = rng.next();
    return u < p6 ? 6 : 1 + Math.floor(((u - p6) / (1 - p6)) * 5);
  };
  return Array.from({ length: n }, () => [face(), face(), face()]);
};

describe('Thị trường suy ra từ biên dự báo', () => {
  it('Lý thuyết khớp số đếm chính xác trên 216 kết cục', () => {
    const exact = exactSumCounts();
    THEORY_MARKETS.sum.forEach((p, i) => expect(p).toBeCloseTo(exact[i + 3] / 216, 12));
    expect(THEORY_MARKETS.bsd.big).toBeCloseTo(81 / 216, 12);
    expect(THEORY_MARKETS.bsd.small).toBeCloseTo(81 / 216, 12);
    expect(THEORY_MARKETS.bsd.draw).toBeCloseTo(54 / 216, 12);
    expect(THEORY_MARKETS.anyTriple).toBeCloseTo(6 / 216, 12);
    expect(THEORY_MARKETS.pair).toBeCloseTo(90 / 216, 12);
    expect(THEORY_MARKETS.faces[0].any).toBeCloseTo(91 / 216, 12);
    expect(THEORY_MARKETS.faces[0].exact).toEqual([125 / 216, 75 / 216, 15 / 216, 1 / 216].map((x) => expect.closeTo(x, 12)));
  });

  it('Mọi mô hình: mỗi vị trí tổng = 1, mọi thị trường tổng = 1', () => {
    const s = emptyState();
    for (const [i, r] of uniformDraws(400, 'sum1').entries()) updateState(s, String(i).padStart(7, '0'), r);
    const f = modelForecasts(s);
    for (const m of FORECAST_MODELS) {
      for (const row of f[m]) expect(row.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
      const mk = marketsOf(f[m]);
      expect(mk.sum.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
      expect(mk.bsd.big + mk.bsd.small + mk.bsd.draw).toBeCloseTo(1, 9);
      for (const face of mk.faces) expect(face.exact.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
      expect(mk.triples.reduce((a, b) => a + b, 0)).toBeCloseTo(mk.anyTriple, 12);
      for (const row of compactMarginals(f[m])) expect(row.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 8);
    }
  });

  it('Không rò rỉ tương lai: dự báo chỉ phụ thuộc các kỳ đã cập nhật', () => {
    const draws = uniformDraws(300, 'leak');
    const a = emptyState();
    const b = emptyState();
    for (let i = 0; i < 250; i++) {
      updateState(a, String(i), draws[i]);
      updateState(b, String(i), draws[i]);
    }
    const before = JSON.stringify(modelForecasts(a));
    // b "biết" thêm kỳ 250 nhưng a thì không: dự báo của a không đổi khi tương lai đổi.
    updateState(b, '250', draws[250]);
    expect(JSON.stringify(modelForecasts(a))).toBe(before);
    expect(JSON.stringify(modelForecasts(b))).not.toBe(before);
  });

  it('Điểm: lý thuyết có gain 0; Brier/RPS nằm trong miền hợp lệ', () => {
    const s = scoreForecast(uniformMarginals(), [1, 1, 4]);
    expect(s.gain).toBeCloseTo(0, 12);
    expect(s.brierBsd).toBeGreaterThanOrEqual(0);
    expect(s.brierBsd).toBeLessThanOrEqual(2);
    expect(s.rpsSum).toBeGreaterThanOrEqual(0);
    expect(s.rpsSum).toBeLessThanOrEqual(1);
    expect(s.big).toBe(false);
    expect(gainOf([[1, 0, 0, 0, 0, 0].map((x) => x * 0.5 + 0.5 / 6), uniformMarginals()[1], uniformMarginals()[2]], [1, 3, 3])).toBeGreaterThan(0);
  });

  it('Tần suất thực tế cùng dạng thị trường', () => {
    const e = empiricalMarkets([
      [1, 1, 1],
      [1, 2, 2],
      [3, 4, 6],
      [6, 6, 5],
    ]);
    expect(e.anyTriple).toBe(0.25);
    expect(e.pair).toBe(0.5);
    expect(e.faces[0].any).toBe(0.5);
    expect(e.bsd.big).toBe(0.5); // 13 và 17
    expect(e.bsd.small).toBe(0.5); // 3 và 5
  });

  it('Tự chỉnh nửa chu kỳ: chọn cửa sổ ngắn khi xác suất đổi nhanh, dài khi ổn định', () => {
    const rng = createRng('drift');
    const drifting = Array.from({ length: 6000 }, (_, i) => {
      const hot = (Math.floor(i / 300) % 6) + 1; // mỗi 300 kỳ một số "nóng" mới với xác suất 0,5
      return [0, 1, 2].map(() => (rng.next() < 0.5 ? hot : rng.int(1, 6)));
    });
    expect(tuneHalfLife(drifting).halfLife).toBeLessThanOrEqual(100);
    expect(tuneHalfLife(uniformDraws(6000, 'stable')).halfLife).toBe(1600);
    const { state, tuning } = rebuildState(uniformDraws(500, 'rb').map((r, i) => ({ code: String(i).padStart(7, '0'), result: r })));
    expect(state.n).toBe(500);
    expect(state.tuned.halfLife).toBe(tuning.halfLife);
    expect(state.lastCode).toBe('0000499');
  });
});

describe('Lên ngôi / bị hạ (e-value, chịu được kiểm tra liên tục)', () => {
  it('Dữ liệu đồng đều: không mô hình nào lên ngôi (≤ 1 % trên 100 mô phỏng × 20.000 kỳ)', () => {
    let falsePromotions = 0;
    for (let k = 0; k < 100; k++) {
      const { board } = replay(uniformDraws(20_000, `u${k}`));
      if (board.events.some((e) => e.kind === 'promote')) falsePromotions++;
    }
    expect(falsePromotions).toBeLessThanOrEqual(1);
  }, 600_000);

  it('Xúc xắc lệch (số 6 = 0,20): mô hình phù hợp lên ngôi trong ≤ 5.000 kỳ', () => {
    for (const seed of ['b1', 'b2', 'b3']) {
      const { events } = replay(biasedDraws(5000, seed));
      const promo = events.find((e) => e.kind === 'promote');
      expect(promo, seed).toBeDefined();
      expect(['pooled', 'bayes', 'ewma', 'tuned', 'ensemble', 'hot']).toContain(promo!.model);
      expect(Number(promo!.at)).toBeLessThanOrEqual(5000);
    }
  });

  it('Lợi thế mất (lệch rồi trở về đồng đều): nhà vô địch bị hạ', () => {
    const draws = [...biasedDraws(6000, 'shift', 0.3), ...uniformDraws(30_000, 'after')];
    const { board, events } = replay(draws);
    const promoted = events.find((e) => e.kind === 'promote');
    expect(promoted).toBeDefined();
    const demoted = events.find((e) => e.kind === 'demote' && e.model === promoted!.model);
    expect(demoted).toBeDefined();
    expect(Number(demoted!.at)).toBeGreaterThan(6000);
    expect(board.models[promoted!.model].resets).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it('Bảng xếp hạng: lý thuyết đứng cuối, có tiến độ tới ngưỡng, có hiệu chỉnh khi chấm đủ', () => {
    const { board } = replay(uniformDraws(800, 'lb'), { full: true });
    const lb = leaderboard(board);
    expect(lb).toHaveLength(FORECAST_MODELS.length);
    expect(lb[lb.length - 1].model).toBe('uniform');
    expect(lb.find((r) => r.model === 'uniform')!.meanGain).toBe(0);
    for (const r of lb) expect(r.progress).toBeGreaterThanOrEqual(0);
    expect(lb[0].brierBsd).not.toBeNull();
    expect(calibration(board, 'hot').reduce((s, c) => s + c.n, 0)).toBe(799);
    expect(PROMOTE_LOG_THRESHOLD).toBeCloseTo(Math.log(CANDIDATE_MODELS.length / 0.01), 12);
    const b = emptyBoard();
    recordScores(b, { hot: { gain: 1 } }, 'x');
    expect(b.models.hot.n).toBe(1);
    expect(b.champion).toBeNull();
  });
});

describe('Giám sát RNG', () => {
  it('Dữ liệu đồng đều: không báo động; dữ liệu lệch: báo động', () => {
    const ok = rngMonitor(uniformDraws(6000, 'rng-ok'));
    expect(ok.verdict).toBe('ok');
    expect(ok.tests.length).toBe(2 * 15);
    const bad = rngMonitor(biasedDraws(6000, 'rng-bad', 0.22));
    expect(bad.verdict).toBe('alarm');
    expect(bad.alarms.some((a) => a.key === 'faces')).toBe(true);
    expect(rngMonitor(uniformDraws(100, 'few')).verdict).toBe('insufficient');
  });
  it('Benjamini–Hochberg', () => {
    expect(bhQValues([0.01, 0.04, 0.03, 0.5])).toEqual([0.04, 0.04 * 4 / 3, 0.04 * 4 / 3, 0.5].map((x) => expect.closeTo(x, 12)));
  });
});
