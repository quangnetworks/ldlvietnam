import { Hono } from 'hono';
import { z } from 'zod';
import { FORECAST_MODEL_INFO, FORECAST_MODELS, THEORY_MARKETS, empiricalMarkets, marketsOf, normalizeMarginals, type ForecastModel } from '../../engine/bingoForecast';
import { PROMOTE_LOG_THRESHOLD, PROMOTION, calibration, emptyBoard, leaderboard, normalizeBoard, type Board } from '../../engine/bingoChampion';
import { bingoSchedule, drawTimeOf, firstCodeOfDay } from '../../engine/bingoLive';
import { rngMonitor } from '../../engine/bingoRng';
import { vnClock } from '../../engine/decision';
import { dayAnchor } from '../db/bingoTime';
import { getSetting } from '../db/settings';
import { actorFromContext, auditStatement } from '../lib/audit';
import { cached } from '../lib/cache';
import { ApiError, PaginationQuery, conflict, notFound, nowIso, pageMeta, parseJson, parseQuery } from '../lib/http';
import type { AppEnv } from '../lib/types';
import { COLLECTOR_SOURCE, SCRAPE_WINDOW, collectorStatus, loadState, requestCollectorFetch, runBingoPipeline, type FeaturesRecord, type LockedModels, type ScrapeState } from '../services/bingoPipeline';

export const bingoForecastRoutes = new Hono<AppEnv>();

const ALIVE = "verification_status != 'rejected'";

async function lastDraw(db: D1Database) {
  return db.prepare(`SELECT draw_code, draw_date, d1, d2, d3, imported_at, verification_status FROM bingo18_draws WHERE ${ALIVE} ORDER BY draw_code DESC LIMIT 1`).first<{ draw_code: string; draw_date: string; d1: number; d2: number; d3: number; imported_at: string; verification_status: string }>();
}

async function recentResults(db: D1Database, n: number): Promise<number[][]> {
  const { results } = await db.prepare(`SELECT d1, d2, d3 FROM bingo18_draws WHERE ${ALIVE} ORDER BY draw_code DESC LIMIT ?`).bind(n).all<{ d1: number; d2: number; d3: number }>();
  return results.reverse().map((r) => [r.d1, r.d2, r.d3]);
}

/** Dự báo khoá cho kỳ kế tiếp + 4 thị trường (lý thuyết · đang hiển thị · mô hình dẫn đầu · tần suất 500 kỳ) + xếp hạng. */
bingoForecastRoutes.get('/bingo18/forecast', async (c) => {
  const db = c.env.DB;
  const now = nowIso();
  const [board0, feat, forecast, last, enabled, scrape, openConflicts, health, collector] = await Promise.all([
    loadState<Board>(db, 'board'),
    loadState<FeaturesRecord>(db, 'features'),
    db.prepare('SELECT target_code, based_on_code, based_on_count, created_at, display_model, models_json, hash FROM bingo18_forecasts ORDER BY target_code DESC LIMIT 1').first<{ target_code: string; based_on_code: string; based_on_count: number; created_at: string; display_model: string; models_json: string; hash: string }>(),
    lastDraw(db),
    getSetting<{ enabled: boolean; cloud?: boolean }>(db, 'bingo18_source_official', { enabled: true }),
    loadState<ScrapeState>(db, 'scrape'),
    db.prepare("SELECT COUNT(*) AS n FROM bingo18_conflicts WHERE status = 'open'").first<{ n: number }>(),
    db.prepare('SELECT checked_at, trigger_kind, status, http_status, rows_read, new_rows, verified_rows, conflicts, latest_code, message FROM bingo18_source_health ORDER BY id DESC LIMIT 1').first(),
    db.prepare('SELECT checked_at, status, message, latest_code FROM bingo18_source_health WHERE source = ? ORDER BY id DESC LIMIT 1').bind(COLLECTOR_SOURCE).first<{ checked_at: string; status: string; message: string; latest_code: string | null }>(),
  ]);
  const board = normalizeBoard(board0 ?? emptyBoard());
  const lb = leaderboard(board);
  const leader = lb.find((r) => r.model !== 'uniform' && r.draws > 0) ?? null;
  const models = forecast ? (JSON.parse(forecast.models_json) as LockedModels) : null;
  const display = (forecast?.display_model ?? 'uniform') as ForecastModel;
  const recent = last ? await cached(db, 'bingo18:recent500', last.draw_code, async () => empiricalMarkets(await recentResults(db, 500))) : null;
  const today = vnClock(now).date;
  const first = firstCodeOfDay(today, await dayAnchor(db, today));
  const lastTime = last && last.draw_date === today ? drawTimeOf(last.draw_code, first) : null;
  const targetDrawAt = forecast ? drawTimeOf(forecast.target_code, first) : null;
  const champion = board.champion;
  const headline = champion
    ? `${FORECAST_MODEL_INFO[champion].name.toUpperCase()} ĐANG THẮNG LÝ THUYẾT CÓ Ý NGHĨA: XÁC SUẤT HIỂN THỊ LẤY TỪ MÔ HÌNH NÀY`
    : board.scored
      ? `CHƯA MÔ HÌNH NÀO THẮNG NGẪU NHIÊN SAU ${board.scored.toLocaleString('vi-VN')} KỲ KHOÁ TRƯỚC: DÙNG XÁC SUẤT LÝ THUYẾT`
      : 'ĐANG TÍCH LUỸ KỲ KHOÁ TRƯỚC: DÙNG XÁC SUẤT LÝ THUYẾT';
  return c.json({
    data: {
      serverNow: now,
      schedule: bingoSchedule(now),
      headline,
      reasons: [
        champion
          ? `Đạt ngưỡng sau ${board.models[champion].n.toLocaleString('vi-VN')} kỳ: bằng chứng ln E ≥ ${PROMOTE_LOG_THRESHOLD.toLocaleString('vi-VN', { maximumFractionDigits: 2 })}, chịu được việc xem kết quả sau mỗi kỳ. Tỷ lệ trả thưởng khoảng 55 % nên độ lệch nhỏ vẫn không biến thành lãi.`
          : `Một mô hình chỉ thay xác suất lý thuyết khi có ≥ ${PROMOTION.minDraws.toLocaleString('vi-VN')} kỳ khoá trước, bằng chứng ln E ≥ ${PROMOTE_LOG_THRESHOLD.toLocaleString('vi-VN', { maximumFractionDigits: 2 })} (α = 1 %, đã chia cho ${FORECAST_MODELS.length - 1} mô hình) và vẫn hơn lý thuyết trong ${PROMOTION.recentWindow.toLocaleString('vi-VN')} kỳ gần nhất.`,
        leader ? `Dẫn đầu hiện tại: ${FORECAST_MODEL_INFO[leader.model].name}, đi được ${leader.progress.toFixed(0)} % đường tới ngưỡng sau ${leader.draws.toLocaleString('vi-VN')} kỳ.` : 'Chưa có kỳ nào được chấm.',
        'Không có dự báo chắc chắn: mỗi kỳ là 3 số độc lập; con số dưới đây là xác suất, không phải lời hứa.',
      ],
      forecast: forecast
        ? { targetCode: forecast.target_code, targetDrawAt, basedOnCode: forecast.based_on_code, basedOnCount: forecast.based_on_count, lockedAt: forecast.created_at, displayModel: display, hash: forecast.hash }
        : null,
      markets: {
        theory: THEORY_MARKETS,
        display: models?.[display] ? marketsOf(normalizeMarginals(models[display].p)) : THEORY_MARKETS,
        leader: leader && models?.[leader.model] ? { model: leader.model, name: FORECAST_MODEL_INFO[leader.model].name, markets: marketsOf(normalizeMarginals(models[leader.model].p)) } : null,
        recent: recent ? { draws: Math.min(500, feat?.state.n ?? 500), markets: recent.result } : null,
      },
      champion,
      leaderboard: lb.map((r) => ({ ...r, name: FORECAST_MODEL_INFO[r.model].name, description: FORECAST_MODEL_INFO[r.model].description })),
      calibration: leader ? { model: leader.model, points: calibration(board, leader.model) } : null,
      events: board.events.slice(0, 10),
      counts: { scored: board.scored, voided: board.voided, history: feat?.state.n ?? 0 },
      model: feat ? { rebuiltAt: feat.rebuiltAt, tunedHalfLife: feat.tuning.halfLife, tuningGains: feat.tuning.gains } : null,
      data: {
        lastDraw: last ? { code: last.draw_code, date: last.draw_date, drawAt: lastTime, result: [last.d1, last.d2, last.d3], importedAt: last.imported_at, verified: last.verification_status === 'verified' } : null,
        collector: collector
          ? { lastAt: collector.checked_at, status: collector.status, message: collector.message, minutesAgo: Math.floor((Date.parse(now) - Date.parse(collector.checked_at)) / 60000) }
          : null,
        collectorLive: await collectorStatus(db, now),
        source: { enabled: enabled.enabled, cloud: !!enabled.cloud, pausedUntil: scrape?.pausedUntil && scrape.pausedUntil > now ? scrape.pausedUntil : null, lastStatus: scrape?.lastStatus ?? null, lastMessage: scrape?.lastMessage ?? null, lastAttemptAt: scrape?.lastAttemptAt ?? null, lastCheck: health ?? null },
        openConflicts: openConflicts?.n ?? 0,
      },
    },
  });
});

/** Giám sát RNG + chất lượng dữ liệu (lưu đệm theo kỳ mới nhất). */
bingoForecastRoutes.get('/bingo18/forecast/rng', async (c) => {
  const db = c.env.DB;
  const last = await lastDraw(db);
  if (!last) return c.json({ data: { report: rngMonitor([]), quality: null, computedAt: nowIso() } });
  const r = await cached(db, 'bingo18:rng', last.draw_code, async () => {
    const { results } = await db.prepare(`SELECT draw_code, d1, d2, d3 FROM bingo18_draws WHERE ${ALIVE} ORDER BY draw_code DESC LIMIT 5000`).all<{ draw_code: string; d1: number; d2: number; d3: number }>();
    const rows = results.reverse();
    const span = rows.length ? Number(rows[rows.length - 1].draw_code) - Number(rows[0].draw_code) + 1 : 0;
    return { report: rngMonitor(rows.map((x) => [x.d1, x.d2, x.d3])), quality: { window: rows.length, fromCode: rows[0]?.draw_code ?? null, toCode: last.draw_code, missing: Math.max(0, span - rows.length) } };
  });
  return c.json({ data: { ...r.result, computedAt: r.computedAt } });
});

/** Lịch sử dự báo đã khoá và điểm (phân trang). */
bingoForecastRoutes.get('/bingo18/forecast/history', async (c) => {
  const q = parseQuery(c, PaginationQuery);
  const db = c.env.DB;
  const total = (await db.prepare('SELECT COUNT(*) AS n FROM bingo18_forecasts').first<{ n: number }>())!.n;
  const { results } = await db
    .prepare(
      `SELECT f.target_code, f.created_at, f.display_model, f.hash, s.d1, s.d2, s.d3, s.scored_at, s.void_reason, s.scores_json
       FROM bingo18_forecasts f LEFT JOIN bingo18_forecast_scores s ON s.target_code = f.target_code
       ORDER BY f.target_code DESC LIMIT ? OFFSET ?`,
    )
    .bind(q.page_size, (q.page - 1) * q.page_size)
    .all<{ target_code: string; created_at: string; display_model: string; hash: string; d1: number | null; d2: number | null; d3: number | null; scored_at: string | null; void_reason: string | null; scores_json: string | null }>();
  return c.json({
    data: results.map((r) => ({
      targetCode: r.target_code,
      lockedAt: r.created_at,
      displayModel: r.display_model,
      hash: r.hash,
      result: r.d1 == null ? null : [r.d1, r.d2, r.d3],
      scoredAt: r.scored_at,
      voidReason: r.void_reason,
      gains: r.scores_json ? Object.fromEntries(Object.entries(JSON.parse(r.scores_json) as Record<string, { g: number }>).map(([m, s]) => [m, s.g])) : null,
    })),
    meta: pageMeta(q.page, q.page_size, total),
  });
});

/** Nhật ký đọc nguồn + xung đột đang mở. */
bingoForecastRoutes.get('/bingo18/source-health', async (c) => {
  const q = parseQuery(c, PaginationQuery);
  const db = c.env.DB;
  const total = (await db.prepare('SELECT COUNT(*) AS n FROM bingo18_source_health').first<{ n: number }>())!.n;
  const [{ results }, { results: conflicts }] = await Promise.all([
    db.prepare('SELECT * FROM bingo18_source_health ORDER BY id DESC LIMIT ? OFFSET ?').bind(q.page_size, (q.page - 1) * q.page_size).all(),
    db.prepare("SELECT draw_code, existing_json, official_json, detected_at FROM bingo18_conflicts WHERE status = 'open' ORDER BY draw_code DESC LIMIT 50").all<{ draw_code: string; existing_json: string; official_json: string; detected_at: string }>(),
  ]);
  return c.json({
    data: { events: results, conflicts: conflicts.map((x) => ({ code: x.draw_code, existing: JSON.parse(x.existing_json), official: JSON.parse(x.official_json), detectedAt: x.detected_at })) },
    meta: pageMeta(q.page, q.page_size, total),
  });
});

/**
 * Quản trị bấm "Lấy kết quả ngay".
 * Máy chủ không tự đọc vietlott.vn (bị từ chối) ⇒ xếp yêu cầu cho bộ thu Windows; bộ thu hỏi mỗi 10 giây, đọc ngay
 * và gửi trang lên; giao diện theo dõi qua GET /bingo18/fetch-status.
 */
bingoForecastRoutes.post('/bingo18/fetch-now', async (c) => {
  const setting = await getSetting<{ enabled: boolean; cloud?: boolean }>(c.env.DB, 'bingo18_source_official', { enabled: true });
  if (setting.enabled && !setting.cloud) {
    const st = await requestCollectorFetch(c.env.DB, nowIso(), c.get('user').id);
    return c.json({ data: { queued: true, collector: st } }, 202);
  }
  const out = await runBingoPipeline(actorFromContext(c), { trigger: 'manual' });
  if (out.busy) throw conflict('Pipeline đang chạy, thử lại sau vài giây.');
  if (out.scrape && !out.scrape.ran && out.scrape.code === 'too_soon') throw new ApiError(429, 'rate_limited', out.scrape.reason);
  if (out.error) throw new ApiError(500, 'pipeline_error', out.error);
  return c.json({ data: out });
});

bingoForecastRoutes.put('/bingo18/source-settings', async (c) => {
  const b0 = await parseJson(c, z.object({ enabled: z.boolean(), cloud: z.boolean().optional() }));
  const db = c.env.DB;
  const before = await getSetting<{ enabled: boolean; cloud?: boolean }>(db, 'bingo18_source_official', { enabled: true });
  const b = { enabled: b0.enabled, cloud: b0.cloud ?? !!before.cloud };
  const user = c.get('user');
  await db.batch([
    db
      .prepare("INSERT INTO app_settings (key, value_json, updated_by, updated_at) VALUES ('bingo18_source_official', ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at")
      .bind(JSON.stringify(b), user.id, nowIso()),
    auditStatement(c, { action: 'bingo18.source_settings', entityType: 'app_settings', entityId: 'bingo18_source_official', before, after: b }),
  ]);
  return c.json({ data: { enabled: b.enabled, cloud: b.cloud, retryGapSeconds: SCRAPE_WINDOW.retryGapSec, maxPerDraw: SCRAPE_WINDOW.maxPerDraw } });
});

/** Quản trị: xử lý xung đột (giữ số của nguồn chính thức hoặc số đã lưu). */
bingoForecastRoutes.post('/bingo18/conflicts/:code/resolve', async (c) => {
  const code = c.req.param('code');
  if (!/^\d{7}$/.test(code)) throw new ApiError(422, 'bad_code', 'Mã kỳ phải gồm 7 chữ số');
  const b = await parseJson(c, z.object({ keep: z.enum(['official', 'existing']) }));
  const db = c.env.DB;
  const cf = await db.prepare("SELECT * FROM bingo18_conflicts WHERE draw_code = ? AND status = 'open'").bind(code).first<{ existing_json: string; official_json: string }>();
  if (!cf) throw notFound('Xung đột đang mở');
  const official = JSON.parse(cf.official_json) as { date: string; result: number[] };
  const draw = await db.prepare('SELECT verification_status FROM bingo18_draws WHERE draw_code = ?').bind(code).first<{ verification_status: string }>();
  const user = c.get('user');
  const now = nowIso();
  const stmts: D1PreparedStatement[] = [];
  if (b.keep === 'official') {
    if (draw?.verification_status === 'verified') throw conflict('Kỳ đã lưu ở trạng thái đã xác minh (bất biến); không thể thay số.');
    const [x, y, z3] = official.result;
    stmts.push(db.prepare("UPDATE bingo18_draws SET draw_date = ?, d1 = ?, d2 = ?, d3 = ?, total = ?, verification_status = 'verified', verified_at = ?, verified_by = ? WHERE draw_code = ?").bind(official.date, x, y, z3, x + y + z3, now, user.id, code));
  }
  stmts.push(
    db.prepare("UPDATE bingo18_conflicts SET status = 'resolved', resolution = ?, resolved_at = ?, resolved_by = ? WHERE draw_code = ?").bind(b.keep, now, user.id, code),
    auditStatement(c, { action: 'bingo18.conflict_resolve', entityType: 'bingo18_draw', entityId: code, before: JSON.parse(cf.existing_json), after: { keep: b.keep, official } }),
  );
  await db.batch(stmts);
  return c.json({ data: { code, keep: b.keep } });
});

/** Trạng thái yêu cầu "Lấy kết quả ngay" và kỳ mới nhất (giao diện hỏi mỗi vài giây trong lúc chờ). */
bingoForecastRoutes.get('/bingo18/fetch-status', async (c) => {
  const db = c.env.DB;
  const now = nowIso();
  const today = vnClock(now).date;
  const [st, last, first] = await Promise.all([collectorStatus(db, now), lastDraw(db), dayAnchor(db, today).then((a) => firstCodeOfDay(today, a))]);
  return c.json({
    data: {
      ...st,
      serverNow: now,
      lastDraw: last ? { code: last.draw_code, date: last.draw_date, drawAt: last.draw_date === today ? drawTimeOf(last.draw_code, first) : null, result: [last.d1, last.d2, last.d3], importedAt: last.imported_at } : null,
    },
  });
});
