/**
 * BINGO18 — PIPELINE MỖI PHÚT (Cron Trigger "* * * * *").
 *  1. Đọc nguồn A (trang kết quả công khai) đúng nhịp: phút +2 sau giờ quay, thử lại phút +5 nếu chưa có kỳ mới
 *     (trang vietlott.vn lưu đệm vài phút nên kết quả có thể xuất hiện muộn tới ~5 phút);
 *     tối đa 2 lần/kỳ; bị chặn / đổi cấu trúc ⇒ tạm dừng nguồn 1 giờ (không vượt chặn).
 *  2. Chấm các dự báo đã khoá mà kết quả kỳ đích vừa có. Dự báo tạo SAU khi kết quả vào hệ thống ⇒ không chấm (void).
 *  3. Cập nhật trạng thái mô hình tăng dần theo mã kỳ.
 *  4. Khoá dự báo cho kỳ kế tiếp (mã kỳ lớn nhất + 1), trước khi kết quả kỳ đó có trong hệ thống.
 *  5. Mỗi đêm (sau 03:00 giờ Việt Nam): dựng lại trạng thái từ toàn bộ lịch sử, chỉnh siêu tham số, dọn nhật ký nguồn cũ.
 */
import { FORECAST_MODELS, compactMarginals, modelForecasts, modelVersion, normalizeMarginals, rebuildFromAggregates, scoreForecast, updateState, type FeatureState, type ForecastModel, type ForecastScore, type Marginals } from '../../engine/bingoForecast';
import { emptyBoard, normalizeBoard, recordScores, type Board, type BoardEvent } from '../../engine/bingoChampion';
import { bingoSchedule } from '../../engine/bingoLive';
import { auditStatement, type ActorCtx } from '../lib/audit';
import { sha256Hex } from '../lib/hash';
import { getSetting } from '../db/settings';
import type { Fetcher } from './sync';
import { OFFICIAL_SOURCE_NAME, classifyResponse, fetchOfficialBingo, ingestOfficialRows, type FetchStatus } from './vietlottBingo';

/** Tên nguồn trong nhật ký khi kết quả do bộ thu trên máy Windows gửi lên. */
export const COLLECTOR_SOURCE = 'vietlott.vn qua bộ thu Windows';

export const SCRAPE_WINDOW = { fromSec: 110, toSec: 335, retryGapSec: 170, maxPerDraw: 2, pauseMinutes: 60, manualGapSec: 60 } as const;
const TAIL_ROWS = 20_000;
const SCORE_LOOKBACK = 500;

export interface ScrapeState {
  slot: string | null;
  attempts: number;
  found: boolean;
  lastAttemptAt: string | null;
  lastManualAt: string | null;
  pausedUntil: string | null;
  lastStatus: FetchStatus | null;
  lastMessage: string | null;
}

export interface FeaturesRecord {
  state: FeatureState;
  builtDate: string;
  rebuiltAt: string;
  tuning: { halfLife: number; gains: Record<string, number>; draws: number };
}

export interface LockedModels {
  [model: string]: { v: string; p: Marginals };
}

const emptyScrape = (): ScrapeState => ({ slot: null, attempts: 0, found: false, lastAttemptAt: null, lastManualAt: null, pausedUntil: null, lastStatus: null, lastMessage: null });

export async function loadState<T>(db: D1Database, key: string): Promise<T | null> {
  const row = await db.prepare('SELECT value_json FROM bingo18_model_state WHERE key = ?').bind(key).first<{ value_json: string }>();
  return row ? (JSON.parse(row.value_json) as T) : null;
}

function saveStmt(db: D1Database, key: string, value: unknown, now: string): D1PreparedStatement {
  return db
    .prepare('INSERT INTO bingo18_model_state (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at')
    .bind(key, JSON.stringify(value), now);
}

/** Khoá chạy (lease) để hai lần chạy không chồng nhau. */
async function acquireLease(db: D1Database, now: string, ttlSec = 55): Promise<boolean> {
  const until = new Date(new Date(now).getTime() + ttlSec * 1000).toISOString();
  const res = await db
    .prepare(
      `INSERT INTO bingo18_model_state (key, value_json, updated_at) VALUES ('lease', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
       WHERE json_extract(bingo18_model_state.value_json, '$.until') < ?`,
    )
    .bind(JSON.stringify({ until }), now, now)
    .run();
  return (res.meta.changes ?? 0) > 0;
}

async function releaseLease(db: D1Database, now: string): Promise<void> {
  await db.prepare("UPDATE bingo18_model_state SET value_json = ?, updated_at = ? WHERE key = 'lease'").bind(JSON.stringify({ until: '' }), now).run();
}

const vnParts = (now: string) => {
  const t = new Date(new Date(now).getTime() + 7 * 3600_000);
  return { date: t.toISOString().slice(0, 10), hour: t.getUTCHours(), secOfDay: t.getUTCHours() * 3600 + t.getUTCMinutes() * 60 + t.getUTCSeconds() };
};
const secondsBetween = (a: string, b: string) => (new Date(b).getTime() - new Date(a).getTime()) / 1000;

export interface ScrapeOutcome {
  ran: boolean;
  code?: 'disabled' | 'paused' | 'too_soon' | 'off_window' | 'collector';
  reason: string;
  status?: FetchStatus;
  inserted?: number;
  verified?: number;
  conflicts?: number;
  latestCode?: string | null;
}

/** Bước 1: đọc nguồn A nếu đúng nhịp (cron) hoặc theo yêu cầu quản trị (manual, ≥ 60 giây giữa hai lần). */
export async function maybeScrape(actor: ActorCtx, now: string, trigger: 'cron' | 'manual', fetcher?: Fetcher): Promise<ScrapeOutcome> {
  const db = actor.db;
  const setting = await getSetting<{ enabled: boolean; cloud?: boolean }>(db, 'bingo18_source_official', { enabled: true });
  if (!setting.enabled) return { ran: false, code: 'disabled', reason: 'Nguồn vietlott.vn đang tắt trong cài đặt.' };
  // vietlott.vn từ chối máy chủ Cloudflare ⇒ mặc định chỉ đọc qua bộ thu trên máy Windows (POST /bingo18/ingest).
  if (!setting.cloud) return { ran: false, code: 'collector', reason: 'Kết quả đến từ bộ thu trên máy Windows; máy chủ không tự đọc vietlott.vn.' };
  const st = { ...emptyScrape(), ...((await loadState<ScrapeState>(db, 'scrape')) ?? {}) };
  if (st.pausedUntil && st.pausedUntil > now) return { ran: false, code: 'paused', reason: `Nguồn tạm dừng đến ${st.pausedUntil} sau khi bị từ chối hoặc đổi cấu trúc.` };
  const sched = bingoSchedule(now);
  const slot = sched.lastDrawAt ? `${sched.date} ${sched.lastDrawAt}` : null;
  if (trigger === 'cron') {
    if (!slot || !sched.lastDrawAt) return { ran: false, code: 'off_window', reason: 'Chưa có kỳ quay nào hôm nay.' };
    const [h, m] = sched.lastDrawAt.split(':').map(Number);
    const since = vnParts(now).secOfDay - (h * 60 + m) * 60;
    if (since < SCRAPE_WINDOW.fromSec || since > SCRAPE_WINDOW.toSec) return { ran: false, code: 'off_window', reason: 'Ngoài khung đọc của kỳ vừa quay.' };
    if (st.slot === slot && (st.found || st.attempts >= SCRAPE_WINDOW.maxPerDraw)) return { ran: false, code: 'off_window', reason: 'Kỳ này đã đọc đủ.' };
    if (st.slot === slot && st.lastAttemptAt && secondsBetween(st.lastAttemptAt, now) < SCRAPE_WINDOW.retryGapSec) return { ran: false, code: 'off_window', reason: 'Chờ lần thử lại.' };
  } else if (st.lastManualAt && secondsBetween(st.lastManualAt, now) >= 0 && secondsBetween(st.lastManualAt, now) < SCRAPE_WINDOW.manualGapSec) {
    return { ran: false, code: 'too_soon', reason: 'Vừa đọc nguồn; thử lại sau 1 phút.' };
  }
  const before = await db.prepare("SELECT MAX(draw_code) AS m FROM bingo18_draws WHERE verification_status != 'rejected'").first<{ m: string | null }>();
  const f = await fetchOfficialBingo(fetcher);
  let ing = { inserted: 0, verified: 0, conflicts: 0, latestCode: null as string | null };
  let status: FetchStatus | 'no_new' = f.status;
  let message = f.message;
  if (f.status === 'ok') {
    try {
      ing = await ingestOfficialRows(actor, f.rows, now);
      if (!ing.inserted && !ing.verified) status = 'no_new';
      if (ing.conflicts) message += ` ${ing.conflicts} kỳ khác số với dữ liệu đã lưu: chờ xử lý xung đột.`;
    } catch (e) {
      status = 'structure_changed';
      message = `Ghi dữ liệu lỗi: ${(e as Error).message}`;
    }
  }
  const found = f.status === 'ok' && ing.latestCode != null && (before?.m == null || ing.latestCode > before.m);
  const pause = f.status === 'blocked' || status === 'structure_changed';
  const next: ScrapeState = {
    ...st,
    slot: trigger === 'cron' ? slot : st.slot,
    attempts: trigger === 'cron' ? (st.slot === slot ? st.attempts + 1 : 1) : st.attempts,
    found: trigger === 'cron' ? found || (st.slot === slot && st.found) : st.found,
    lastAttemptAt: now,
    lastManualAt: trigger === 'manual' ? now : st.lastManualAt,
    pausedUntil: pause ? new Date(new Date(now).getTime() + SCRAPE_WINDOW.pauseMinutes * 60_000).toISOString() : st.pausedUntil,
    lastStatus: f.status,
    lastMessage: message,
  };
  await db.batch([
    db
      .prepare('INSERT INTO bingo18_source_health (checked_at, source, trigger_kind, status, http_status, rows_read, new_rows, verified_rows, conflicts, latest_code, message) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(now, OFFICIAL_SOURCE_NAME, trigger, status, f.httpStatus, f.rows.length, ing.inserted, ing.verified, ing.conflicts, ing.latestCode, message),
    saveStmt(db, 'scrape', next, now),
  ]);
  if (pause) console.log(JSON.stringify({ level: 'warn', msg: 'bingo18_source_paused', status, message }));
  return { ran: true, reason: message, status: f.status, inserted: ing.inserted, verified: ing.verified, conflicts: ing.conflicts, latestCode: ing.latestCode };
}

/** Đọc tổng hợp toàn lịch sử + đuôi 20.000 kỳ để dựng lại trạng thái. */
async function rebuild(db: D1Database, now: string): Promise<FeaturesRecord> {
  const ok = "verification_status != 'rejected'";
  const n = (await db.prepare(`SELECT COUNT(*) AS n FROM bingo18_draws WHERE ${ok}`).first<{ n: number }>())?.n ?? 0;
  const pos = new Array(18).fill(0);
  const { results: pc } = await db
    .prepare(`SELECT 0 AS p, d1 AS x, COUNT(*) AS c FROM bingo18_draws WHERE ${ok} GROUP BY d1 UNION ALL SELECT 1, d2, COUNT(*) FROM bingo18_draws WHERE ${ok} GROUP BY d2 UNION ALL SELECT 2, d3, COUNT(*) FROM bingo18_draws WHERE ${ok} GROUP BY d3`)
    .all<{ p: number; x: number; c: number }>();
  for (const r of pc) pos[r.p * 6 + r.x - 1] = r.c;
  const trans = new Array(108).fill(0);
  const { results: tc } = await db
    .prepare(
      `WITH s AS (SELECT d1, d2, d3, LAG(d1) OVER w AS p1, LAG(d2) OVER w AS p2, LAG(d3) OVER w AS p3 FROM bingo18_draws WHERE ${ok} WINDOW w AS (ORDER BY draw_code))
       SELECT 0 AS p, p1 AS a, d1 AS b, COUNT(*) AS c FROM s WHERE p1 IS NOT NULL GROUP BY p1, d1
       UNION ALL SELECT 1, p2, d2, COUNT(*) FROM s WHERE p2 IS NOT NULL GROUP BY p2, d2
       UNION ALL SELECT 2, p3, d3, COUNT(*) FROM s WHERE p3 IS NOT NULL GROUP BY p3, d3`,
    )
    .all<{ p: number; a: number; b: number; c: number }>();
  for (const r of tc) trans[r.p * 36 + (r.a - 1) * 6 + (r.b - 1)] = r.c;
  const { results: tailDesc } = await db
    .prepare(`SELECT draw_code, d1, d2, d3 FROM bingo18_draws WHERE ${ok} ORDER BY draw_code DESC LIMIT ?`)
    .bind(TAIL_ROWS)
    .all<{ draw_code: string; d1: number; d2: number; d3: number }>();
  const tail = tailDesc.reverse().map((r) => ({ code: r.draw_code, result: [r.d1, r.d2, r.d3] }));
  const { state, tuning } = rebuildFromAggregates({ n, pos, trans }, tail);
  return { state, builtDate: vnParts(now).date, rebuiltAt: now, tuning };
}

export interface AdvanceOutcome {
  rebuilt: boolean;
  scored: number;
  voided: number;
  updated: number;
  locked: string | null;
  events: BoardEvent[];
}

/** Bước 2–5. */
export async function advanceForecasts(actor: ActorCtx, now: string): Promise<AdvanceOutcome> {
  const db = actor.db;
  const out: AdvanceOutcome = { rebuilt: false, scored: 0, voided: 0, updated: 0, locked: null, events: [] };
  let feat = await loadState<FeaturesRecord>(db, 'features');
  const board = normalizeBoard((await loadState<Board>(db, 'board')) ?? emptyBoard());
  const vn = vnParts(now);
  const stmts: D1PreparedStatement[] = [];
  if (!feat || (feat.builtDate !== vn.date && vn.hour >= 3)) {
    const prevHalfLife = feat?.state.tuned.halfLife ?? null;
    feat = await rebuild(db, now);
    out.rebuilt = true;
    stmts.push(db.prepare('DELETE FROM bingo18_source_health WHERE checked_at < ?').bind(new Date(new Date(now).getTime() - 30 * 86_400_000).toISOString()));
    stmts.push(
      auditStatement(actor, {
        action: 'bingo18.model_rebuild',
        entityType: 'bingo18_model',
        after: { draws: feat.state.n, lastCode: feat.state.lastCode, tunedHalfLife: feat.tuning.halfLife, previousHalfLife: prevHalfLife, tuningGains: feat.tuning.gains, tuningDraws: feat.tuning.draws },
      }),
    );
  }
  const state = feat.state;

  // 2) Chấm dự báo đã khoá.
  if (state.lastCode) {
    const from = String(Math.max(0, Number(state.lastCode) - SCORE_LOOKBACK)).padStart(state.lastCode.length, '0');
    const { results: pending } = await db
      .prepare(
        `SELECT f.target_code, f.created_at, f.models_json, d.d1, d.d2, d.d3, d.imported_at
         FROM bingo18_forecasts f
         JOIN bingo18_draws d ON d.draw_code = f.target_code AND d.verification_status != 'rejected'
         LEFT JOIN bingo18_forecast_scores s ON s.target_code = f.target_code
         WHERE f.target_code >= ? AND s.id IS NULL
         ORDER BY f.target_code LIMIT 50`,
      )
      .bind(from)
      .all<{ target_code: string; created_at: string; models_json: string; d1: number; d2: number; d3: number; imported_at: string }>();
    const toRecord: { code: string; scores: Partial<Record<ForecastModel, ForecastScore>> }[] = [];
    const ins: D1PreparedStatement[] = [];
    for (const p of pending) {
      const r = [p.d1, p.d2, p.d3];
      if (!(p.created_at < p.imported_at)) {
        ins.push(db.prepare('INSERT OR IGNORE INTO bingo18_forecast_scores (target_code, d1, d2, d3, scored_at, void_reason, scores_json) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(p.target_code, p.d1, p.d2, p.d3, now, 'Dự báo tạo sau khi kết quả đã có trong hệ thống', '{}'));
        toRecord.push({ code: p.target_code, scores: {} });
        continue;
      }
      const models = JSON.parse(p.models_json) as LockedModels;
      const scores: Partial<Record<ForecastModel, ForecastScore>> = {};
      for (const m of FORECAST_MODELS) if (models[m]) scores[m] = scoreForecast(normalizeMarginals(models[m].p), r);
      const compact = Object.fromEntries(Object.entries(scores).map(([m, s]) => [m, { g: +s!.gain.toFixed(6), bb: +s!.brierBsd.toFixed(6), rps: +s!.rpsSum.toFixed(6), bf: +s!.brierFaces.toFixed(6), bp: +s!.brierPair.toFixed(6), pb: +s!.pBig.toFixed(6) }]));
      ins.push(db.prepare('INSERT OR IGNORE INTO bingo18_forecast_scores (target_code, d1, d2, d3, scored_at, void_reason, scores_json) VALUES (?, ?, ?, ?, ?, NULL, ?)').bind(p.target_code, p.d1, p.d2, p.d3, now, JSON.stringify(compact)));
      toRecord.push({ code: p.target_code, scores });
    }
    if (ins.length) {
      const res = await db.batch(ins);
      res.forEach((x, i) => {
        if (!(x.meta.changes ?? 0)) return; // lần chạy khác đã chấm
        const t = toRecord[i];
        if (!Object.keys(t.scores).length) {
          board.voided++;
          out.voided++;
          return;
        }
        out.events.push(...recordScores(board, t.scores, now));
        out.scored++;
      });
    }
  }

  // 3) Cập nhật trạng thái tăng dần.
  for (;;) {
    const { results } = await db
      .prepare("SELECT draw_code, d1, d2, d3 FROM bingo18_draws WHERE draw_code > ? AND verification_status != 'rejected' ORDER BY draw_code LIMIT 5000")
      .bind(state.lastCode ?? '')
      .all<{ draw_code: string; d1: number; d2: number; d3: number }>();
    for (const r of results) updateState(state, r.draw_code, [r.d1, r.d2, r.d3]);
    out.updated += results.length;
    if (results.length < 5000) break;
  }

  // 4) Khoá dự báo cho kỳ kế tiếp.
  if (state.lastCode) {
    const target = String(Number(state.lastCode) + 1).padStart(state.lastCode.length, '0');
    const exists = await db.prepare('SELECT 1 AS x FROM bingo18_forecasts WHERE target_code = ?').bind(target).first();
    if (!exists) {
      const f = modelForecasts(state);
      const models: LockedModels = Object.fromEntries(FORECAST_MODELS.map((m) => [m, { v: modelVersion(m, state), p: compactMarginals(f[m]) }]));
      const json = JSON.stringify(models);
      const display = board.champion ?? 'uniform';
      const hash = await sha256Hex(`${target}|${state.lastCode}|${display}|${json}`);
      stmts.push(db.prepare('INSERT OR IGNORE INTO bingo18_forecasts (target_code, based_on_code, based_on_count, created_at, display_model, models_json, hash) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(target, state.lastCode, state.n, now, display, json, hash));
      out.locked = target;
    }
  }
  for (const e of out.events) stmts.push(auditStatement(actor, { action: `bingo18.model_${e.kind}`, entityType: 'bingo18_model', entityId: e.model, after: e }));
  // Không có gì mới ⇒ không ghi lại trạng thái (cron chạy mỗi phút).
  if (out.rebuilt || out.updated || out.scored || out.voided || out.locked) stmts.push(saveStmt(db, 'features', feat, now), saveStmt(db, 'board', board, now));
  if (stmts.length) await db.batch(stmts);
  return out;
}

export interface PipelineOutcome {
  busy: boolean;
  scrape: ScrapeOutcome | null;
  advance: AdvanceOutcome | null;
  error: string | null;
}

/** Một lượt pipeline. `trigger = manual` (quản trị bấm "Lấy kết quả ngay") bỏ qua nhịp đọc nhưng vẫn giữ giãn cách 60 giây. */
export async function runBingoPipeline(actor: ActorCtx, opts: { trigger: 'cron' | 'manual'; now?: string; fetcher?: Fetcher }): Promise<PipelineOutcome> {
  const now = opts.now ?? new Date().toISOString();
  const db = actor.db;
  if (!(await acquireLease(db, now))) return { busy: true, scrape: null, advance: null, error: null };
  const out: PipelineOutcome = { busy: false, scrape: null, advance: null, error: null };
  try {
    out.scrape = await maybeScrape(actor, now, opts.trigger, opts.fetcher);
    out.advance = await advanceForecasts(actor, now);
  } catch (e) {
    out.error = (e as Error).message;
    console.error(JSON.stringify({ level: 'error', msg: 'bingo18_pipeline', error: out.error }));
  } finally {
    await releaseLease(db, now);
  }
  return out;
}


export interface CollectorPayload {
  httpStatus: number | null;
  html: string;
  error?: string | null;
  fetchedAt?: string | null;
}

export interface CollectorOutcome {
  status: FetchStatus | 'no_new';
  message: string;
  rows: number;
  inserted: number;
  verified: number;
  conflicts: number;
  latestCode: string | null;
  /** Có kỳ mới hơn kỳ lớn nhất trước đó (bộ thu dừng đọc kỳ này). */
  fresh: boolean;
  /** Bộ thu nên tạm dừng (bị từ chối / trang đổi cấu trúc). */
  pause: boolean;
  advance: AdvanceOutcome | null;
}

/** Nạp trang kết quả do bộ thu Windows gửi lên: đọc bằng cùng bộ phân tích, ghi nhật ký nguồn, rồi chấm và khoá dự báo. */
export async function ingestFromCollector(actor: ActorCtx, p: CollectorPayload, now: string): Promise<CollectorOutcome> {
  const db = actor.db;
  const f = p.httpStatus == null ? { status: 'network_error' as const, httpStatus: null, rows: [], message: `Bộ thu không kết nối được vietlott.vn: ${p.error ?? 'không rõ lỗi'}` } : classifyResponse(p.httpStatus, p.html);
  const before = await db.prepare("SELECT MAX(draw_code) AS m FROM bingo18_draws WHERE verification_status != 'rejected'").first<{ m: string | null }>();
  let ing = { inserted: 0, verified: 0, conflicts: 0, latestCode: null as string | null };
  let status: FetchStatus | 'no_new' = f.status;
  let message = f.message;
  if (f.status === 'ok') {
    ing = await ingestOfficialRows(actor, f.rows, now);
    if (!ing.inserted && !ing.verified) status = 'no_new';
    if (ing.conflicts) message += ` ${ing.conflicts} kỳ khác số với dữ liệu đã lưu: chờ xử lý xung đột.`;
  }
  await db
    .prepare('INSERT INTO bingo18_source_health (checked_at, source, trigger_kind, status, http_status, rows_read, new_rows, verified_rows, conflicts, latest_code, message) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(now, COLLECTOR_SOURCE, 'cron', status, f.httpStatus, f.rows.length, ing.inserted, ing.verified, ing.conflicts, ing.latestCode, message)
    .run();
  let advance: AdvanceOutcome | null = null;
  if (ing.inserted && (await acquireLease(db, now))) {
    try {
      advance = await advanceForecasts(actor, now);
    } finally {
      await releaseLease(db, now);
    }
  }
  return {
    status,
    message,
    rows: f.rows.length,
    ...ing,
    fresh: f.status === 'ok' && ing.latestCode != null && (before?.m == null || ing.latestCode > before.m),
    pause: f.status === 'blocked' || f.status === 'structure_changed',
    advance,
  };
}

// ─────────────── Nút "Lấy kết quả ngay": hàng đợi yêu cầu cho bộ thu Windows ───────────────

/** Yêu cầu còn hiệu lực trong 2 phút; bộ thu hỏi mỗi 10 giây. */
export const REQUEST_TTL_MS = 120_000;
/** Bộ thu coi là đang hoạt động nếu đã hỏi máy chủ trong 45 giây gần nhất. */
export const COLLECTOR_ONLINE_MS = 45_000;

export interface CollectorRequest {
  requestedAt: string;
  requestedBy: string;
  fulfilledAt: string | null;
  result: { status: string; message: string; inserted: number; latestCode: string | null } | null;
}

export const isPending = (r: CollectorRequest | null, now: string): boolean =>
  !!r && !r.fulfilledAt && Date.parse(now) - Date.parse(r.requestedAt) < REQUEST_TTL_MS;

/** Ghi nhịp tim của bộ thu (tối đa mỗi 30 giây một lần, trừ khi `force`). */
export async function collectorHeartbeat(db: D1Database, now: string, force: boolean): Promise<void> {
  const hb = await loadState<{ lastSeenAt: string }>(db, 'collector_seen');
  if (!force && hb && Date.parse(now) - Date.parse(hb.lastSeenAt) < 30_000) return;
  await saveStmt(db, 'collector_seen', { lastSeenAt: now }, now).run();
}

/** Sau mỗi lần bộ thu gửi trang lên: đánh dấu yêu cầu đang chờ là đã xong, kèm kết quả. */
export async function fulfillCollectorRequest(db: D1Database, now: string, out: CollectorOutcome): Promise<void> {
  const req = await loadState<CollectorRequest>(db, 'collector_request');
  if (!isPending(req, now)) return;
  await saveStmt(db, 'collector_request', { ...req!, fulfilledAt: now, result: { status: out.status, message: out.message, inserted: out.inserted, latestCode: out.latestCode } }, now).run();
}

export interface CollectorStatus {
  online: boolean;
  lastSeenAt: string | null;
  request: CollectorRequest | null;
  pending: boolean;
}

export async function collectorStatus(db: D1Database, now: string): Promise<CollectorStatus> {
  const [hb, req] = await Promise.all([loadState<{ lastSeenAt: string }>(db, 'collector_seen'), loadState<CollectorRequest>(db, 'collector_request')]);
  return { online: !!hb && Date.parse(now) - Date.parse(hb.lastSeenAt) < COLLECTOR_ONLINE_MS, lastSeenAt: hb?.lastSeenAt ?? null, request: req, pending: isPending(req, now) };
}

/** Quản trị bấm nút: tạo yêu cầu mới (gộp các lần bấm trong lúc yêu cầu trước còn chờ). */
export async function requestCollectorFetch(db: D1Database, now: string, by: string): Promise<CollectorStatus> {
  const st = await collectorStatus(db, now);
  if (st.pending) return st;
  const request: CollectorRequest = { requestedAt: now, requestedBy: by, fulfilledAt: null, result: null };
  await saveStmt(db, 'collector_request', request, now).run();
  return { ...st, request, pending: true };
}
