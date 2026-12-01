/**
 * Nguồn A: trang kết quả Bingo18 CÔNG KHAI của vietlott.vn (bảng 6 kỳ gần nhất, render sẵn ở server).
 *
 * Quy tắc thu thập (không vượt chặn):
 *  - Một yêu cầu GET bình thường, User-Agent ghi đúng tên ứng dụng; không giả trình duyệt, không proxy,
 *    không giải captcha, không gọi API nội bộ (ajaxpro).
 *  - Nhịp gọi do pipeline quyết định: tối đa 2 lần cho mỗi kỳ quay.
 *  - Gặp 403/429/503, trang thử thách hoặc HTML đổi cấu trúc ⇒ trả trạng thái để pipeline tạm dừng nguồn.
 */
import { isValidResult, type BingoResult } from '../../engine/bingo18';
import { sha256Hex } from '../lib/hash';
import type { ActorCtx } from '../lib/audit';
import { getAnyGame } from '../db/games';
import type { Fetcher } from './sync';

export const VIETLOTT_BINGO_URL = 'https://vietlott.vn/vi/trung-thuong/ket-qua-trung-thuong/winning-number-bingo18';
export const OFFICIAL_SOURCE_NAME = 'vietlott.vn (trang kết quả công khai)';
export const OFFICIAL_USER_AGENT = 'QuantumFull/1.0 (+https://quantum.vanquang.xyz; doc trang ket qua cong khai, toi da 2 lan moi ky)';

export interface OfficialRow {
  code: string;
  date: string;
  result: BingoResult;
}

export type FetchStatus = 'ok' | 'blocked' | 'http_error' | 'structure_changed' | 'network_error';

export interface OfficialFetch {
  status: FetchStatus;
  httpStatus: number | null;
  rows: OfficialRow[];
  message: string;
}

const BLOCK_MARKERS = /captcha|cf-chl|challenge-platform|just a moment|access denied|attention required|request blocked|bot detection/i;

/** Đọc bảng kết quả. Mỗi dòng phải có ngày dd/mm/yyyy, mã kỳ #NNNNNNN, đúng 3 số 1–6 và tổng khớp. */
export function parseVietlottBingo(html: string): { rows: OfficialRow[]; rejected: number } {
  const rows: OfficialRow[] = [];
  let rejected = 0;
  for (const chunk of html.split(/<tr[\s>]/i).slice(1)) {
    const code = /#(\d{7})\s*<\/a>/.exec(chunk)?.[1];
    if (!code) continue;
    const d = />\s*(\d{2})\/(\d{2})\/(\d{4})\s*<\/a>/.exec(chunk);
    const balls = [...chunk.matchAll(/bong_tron_bingo[^>]*>\s*(\d+)\s*</g)].map((m) => Number(m[1]));
    const totals = [...chunk.matchAll(/<td[^>]*>\s*(\d{1,2})\s*<\/td>/g)].map((m) => Number(m[1]));
    const result = balls as BingoResult;
    if (!d || balls.length !== 3 || !isValidResult(result) || (totals.length && totals[0] !== balls[0] + balls[1] + balls[2])) {
      rejected++;
      continue;
    }
    rows.push({ code, date: `${d[3]}-${d[2]}-${d[1]}`, result: [result[0], result[1], result[2]] });
  }
  return { rows, rejected };
}

/** Phân loại phản hồi: bị chặn, lỗi HTTP, đổi cấu trúc hay đọc được. */
export function classifyResponse(httpStatus: number, html: string): OfficialFetch {
  if (httpStatus === 403 || httpStatus === 429 || httpStatus === 503) return { status: 'blocked', httpStatus, rows: [], message: `Nguồn từ chối truy cập (HTTP ${httpStatus}); tạm dừng nguồn, không thử vượt chặn.` };
  if (httpStatus !== 200) return { status: 'http_error', httpStatus, rows: [], message: `Nguồn trả về HTTP ${httpStatus}.` };
  const { rows, rejected } = parseVietlottBingo(html);
  if (!rows.length && BLOCK_MARKERS.test(html)) return { status: 'blocked', httpStatus, rows: [], message: 'Nguồn trả trang thử thách chống bot; tạm dừng nguồn, không thử vượt chặn.' };
  if (!rows.length) return { status: 'structure_changed', httpStatus, rows: [], message: 'Không đọc được bảng kết quả (trang có thể đã đổi cấu trúc).' };
  return { status: 'ok', httpStatus, rows, message: rejected ? `Đọc ${rows.length} kỳ, bỏ ${rejected} dòng sai định dạng.` : `Đọc ${rows.length} kỳ.` };
}

export async function fetchOfficialBingo(fetcher: Fetcher = fetch): Promise<OfficialFetch> {
  try {
    const res = await fetcher(VIETLOTT_BINGO_URL, { headers: { 'user-agent': OFFICIAL_USER_AGENT, accept: 'text/html' }, redirect: 'follow', signal: AbortSignal.timeout(15_000) });
    const html = res.status === 200 ? await res.text() : '';
    return classifyResponse(res.status, html);
  } catch (e) {
    return { status: 'network_error', httpStatus: null, rows: [], message: `Không kết nối được nguồn: ${(e as Error).message}` };
  }
}

export interface IngestResult {
  inserted: number;
  verified: number;
  conflicts: number;
  latestCode: string | null;
}

const vnToday = (nowIso: string) => new Date(new Date(nowIso).getTime() + 7 * 3600_000).toISOString().slice(0, 10);

/**
 * Ghi các kỳ đọc từ trang chính thức:
 *  - kỳ mới ⇒ thêm với trạng thái ĐÃ XÁC MINH (nguồn là nhà phát hành);
 *  - kỳ đã có (từ nguồn mở / nhập tay) và trùng số ⇒ nâng lên ĐÃ XÁC MINH;
 *  - kỳ đã có nhưng KHÁC số ⇒ ghi xung đột, không tự ghi đè.
 */
export async function ingestOfficialRows(actor: ActorCtx, rows: OfficialRow[], nowIso: string): Promise<IngestResult> {
  const db = actor.db;
  const today = vnToday(nowIso);
  const valid = rows.filter((r) => r.date <= today);
  const out: IngestResult = { inserted: 0, verified: 0, conflicts: 0, latestCode: valid.reduce<string | null>((m, r) => (m == null || r.code > m ? r.code : m), null) };
  if (!valid.length) return out;
  const src = await db.prepare('SELECT id FROM data_sources WHERE name = ?').bind(OFFICIAL_SOURCE_NAME).first<{ id: number }>();
  if (!src) throw new Error('Chưa đăng ký nguồn vietlott.vn (migration 0010)');
  const game = await getAnyGame(db, 'bingo18');
  const codes = valid.map((r) => r.code);
  const { results: existing } = await db
    .prepare(`SELECT draw_code, draw_date, d1, d2, d3, verification_status FROM bingo18_draws WHERE draw_code IN (${codes.map(() => '?').join(', ')})`)
    .bind(...codes)
    .all<{ draw_code: string; draw_date: string; d1: number; d2: number; d3: number; verification_status: string }>();
  const byCode = new Map(existing.map((e) => [e.draw_code, e]));
  const fresh = valid.filter((r) => !byCode.has(r.code));
  const stmts: D1PreparedStatement[] = [];
  let jobId: number | null = null;
  if (fresh.length) {
    const payloadHash = await sha256Hex(fresh.map((r) => `${r.code}|${r.date}|${r.result.join('')}`).join('\n'));
    const job = await db
      .prepare(
        `INSERT INTO import_jobs (game_id, data_source_id, format, status, source_url, retrieved_at, payload_hash, total_rows, inserted, duplicates, conflicts, invalid, errors_json, created_by)
         VALUES (?, ?, 'api', 'completed', ?, ?, ?, ?, ?, 0, 0, 0, '[]', ?) RETURNING id`,
      )
      .bind(game.id, src.id, VIETLOTT_BINGO_URL, nowIso, payloadHash, fresh.length, fresh.length, actor.actorId)
      .first<{ id: number }>();
    jobId = job!.id;
  }
  for (const r of fresh) {
    const hash = await sha256Hex(`bingo18|${r.code}|${r.date}|${r.result.join('-')}`);
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO bingo18_draws (draw_code, draw_date, d1, d2, d3, total, data_source_id, import_job_id, source_hash, verification_status, verified_at, verified_by, imported_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified', ?, ?, ?)`,
        )
        .bind(r.code, r.date, r.result[0], r.result[1], r.result[2], r.result[0] + r.result[1] + r.result[2], src.id, jobId, hash, nowIso, actor.actorId, nowIso),
    );
  }
  const verifyStmts: D1PreparedStatement[] = [];
  const conflictStmts: D1PreparedStatement[] = [];
  for (const r of valid) {
    const e = byCode.get(r.code);
    if (!e) continue;
    const same = e.draw_date === r.date && e.d1 === r.result[0] && e.d2 === r.result[1] && e.d3 === r.result[2];
    if (same && e.verification_status === 'unverified') {
      verifyStmts.push(db.prepare("UPDATE bingo18_draws SET verification_status = 'verified', verified_at = ?, verified_by = ? WHERE draw_code = ? AND verification_status = 'unverified'").bind(nowIso, actor.actorId, r.code));
    } else if (!same) {
      out.conflicts++;
      conflictStmts.push(
        db
          .prepare("INSERT OR IGNORE INTO bingo18_conflicts (draw_code, existing_json, official_json, detected_at) VALUES (?, ?, ?, ?)")
          .bind(r.code, JSON.stringify({ date: e.draw_date, result: [e.d1, e.d2, e.d3], status: e.verification_status }), JSON.stringify({ date: r.date, result: r.result }), nowIso),
      );
    }
  }
  stmts.push(...verifyStmts, ...conflictStmts);
  if (!stmts.length) return out;
  const res = await db.batch(stmts);
  out.inserted = res.slice(0, fresh.length).reduce((s, x) => s + (x.meta.changes ?? 0), 0);
  out.verified = res.slice(fresh.length, fresh.length + verifyStmts.length).reduce((s, x) => s + (x.meta.changes ?? 0), 0);
  if (jobId != null && out.inserted !== fresh.length) await db.prepare('UPDATE import_jobs SET inserted = ?, duplicates = ? WHERE id = ?').bind(out.inserted, fresh.length - out.inserted, jobId).run();
  return out;
}
