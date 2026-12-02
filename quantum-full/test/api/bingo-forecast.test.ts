import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { ADMIN, api, VIEWER } from './helpers';
import { VIETLOTT_BINGO_TABLE } from '../vietlottFixtures';
import { advanceForecasts, loadState, maybeScrape, runBingoPipeline } from '../../src/worker/services/bingoPipeline';
import { dayResults } from '../../src/worker/db/bingoTime';
import type { Board } from '../../src/engine/bingoChampion';

const actor = { db: env.DB, actorId: 'test:cron', actorRole: 'system', requestId: null, ip: null };
const page = (status = 200, body = `<html>${VIETLOTT_BINGO_TABLE}</html>`) => async () => new Response(body, { status, headers: { 'content-type': 'text/html' } });
const vn = (date: string, time: string) => new Date(`${date}T${time}+07:00`).toISOString();
const code = (n: number) => String(n).padStart(7, '0');
const INGEST = 'test-ingest-token-0123456789abcdef0123456789abcdef';
/** Bật đọc vietlott.vn từ máy chủ (mặc định tắt vì vietlott.vn từ chối Cloudflare; dùng bộ thu Windows). */
const cloudOn = () => env.DB.prepare("UPDATE app_settings SET value_json = '{\"enabled\":true,\"cloud\":true}' WHERE key = 'bingo18_source_official'").run();

/** 159 kỳ của ngày 30/11 (mã 0198601 → 0198759), như nguồn mở; để suy giờ quay ngày 01/12. */
async function seedHistory() {
  const src = (await env.DB.prepare("SELECT id FROM data_sources WHERE kind = 'third_party' LIMIT 1").first<{ id: number }>())!.id;
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < 159; i++) {
    const r = [(i % 6) + 1, ((i * 5) % 6) + 1, ((i * 7 + 3) % 6) + 1];
    stmts.push(env.DB.prepare('INSERT OR IGNORE INTO bingo18_draws (draw_code, draw_date, d1, d2, d3, total, data_source_id, source_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(code(198601 + i), '2026-11-30', r[0], r[1], r[2], r[0] + r[1] + r[2], src, `seed${i}`));
  }
  await env.DB.batch(stmts);
  return src;
}

describe('BINGO18 Prediction System: pipeline, khoá trước, chấm điểm, quyền', () => {
  it('Đọc nguồn chính thức, khoá dự báo, chấm, void khi khoá muộn, xung đột, giờ quay suy ra', async () => {
    const src = await seedHistory();
    await cloudOn();
    // Kỳ 0198835 đã có từ nguồn mở nhưng KHÁC số ⇒ xung đột; kỳ 0198834 trùng số ⇒ được nâng lên đã xác minh.
    await env.DB.batch([
      env.DB.prepare('INSERT INTO bingo18_draws (draw_code, draw_date, d1, d2, d3, total, data_source_id, source_hash) VALUES (?, ?, 1, 1, 1, 3, ?, ?)').bind('0198835', '2026-12-01', src, 'x35'),
    ]);
    const official = await import('../vietlottFixtures').then((m) => m.VIETLOTT_BINGO_TABLE);
    const row34 = /#0198834[\s\S]*?bong_tron_bingo small">(\d)<\/span>\s*<span class="bong_tron_bingo small">(\d)<\/span>\s*<span class="bong_tron_bingo small">(\d)/.exec(official)!;
    await env.DB.prepare('INSERT INTO bingo18_draws (draw_code, draw_date, d1, d2, d3, total, data_source_id, source_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind('0198834', '2026-12-01', +row34[1], +row34[2], +row34[3], +row34[1] + +row34[2] + +row34[3], src, 'x34')
      .run();

    const out = await runBingoPipeline(actor, { trigger: 'manual', fetcher: page() });
    expect(out.error).toBeNull();
    expect(out.scrape).toMatchObject({ ran: true, status: 'ok', inserted: 4, verified: 1, conflicts: 1, latestCode: '0198838' });
    expect(out.advance!.rebuilt).toBe(true);
    expect(out.advance!.locked).toBe('0198839');
    const d38 = await env.DB.prepare("SELECT verification_status FROM bingo18_draws WHERE draw_code = '0198838'").first<{ verification_status: string }>();
    expect(d38!.verification_status).toBe('verified');
    const h = await env.DB.prepare('SELECT status, new_rows, conflicts FROM bingo18_source_health ORDER BY id DESC LIMIT 1').first();
    expect(h).toMatchObject({ status: 'ok', new_rows: 4, conflicts: 1 });

    // Giờ quay suy từ ngày 30/11 đủ 159 kỳ: 0198760 là 06:05 ngày 01/12 ⇒ 0198838 là 13:53.
    const today = await dayResults(env.DB, '2026-12-01', 10);
    expect(today[0]).toMatchObject({ code: '0198838', drawAt: '13:53', verified: true });

    // Dự báo bất biến.
    await expect(env.DB.prepare("UPDATE bingo18_forecasts SET display_model = 'hot' WHERE target_code = '0198839'").run()).rejects.toThrow(/immutable/);
    await expect(env.DB.prepare("DELETE FROM bingo18_forecasts WHERE target_code = '0198839'").run()).rejects.toThrow(/immutable/);

    // Kết quả kỳ đích về SAU khi khoá ⇒ được chấm; mọi mô hình có điểm.
    await new Promise((r) => setTimeout(r, 5));
    await env.DB.prepare('INSERT INTO bingo18_draws (draw_code, draw_date, d1, d2, d3, total, data_source_id, source_hash) VALUES (?, ?, 2, 5, 6, 13, ?, ?)').bind('0198839', '2026-12-01', src, 'x39').run();
    const adv = await advanceForecasts(actor, new Date().toISOString());
    expect(adv.scored).toBe(1);
    expect(adv.locked).toBe('0198840');
    const score = await env.DB.prepare("SELECT void_reason, scores_json FROM bingo18_forecast_scores WHERE target_code = '0198839'").first<{ void_reason: string | null; scores_json: string }>();
    expect(score!.void_reason).toBeNull();
    const parsed = JSON.parse(score!.scores_json);
    expect(Object.keys(parsed)).toHaveLength(9);
    expect(parsed.uniform.g).toBe(0);
    await expect(env.DB.prepare("DELETE FROM bingo18_forecast_scores WHERE target_code = '0198839'").run()).rejects.toThrow(/immutable/);

    // Dự báo "khoá" SAU khi kết quả đã vào hệ thống ⇒ không được chấm (void), không vào bảng xếp hạng.
    await env.DB.prepare('INSERT INTO bingo18_draws (draw_code, draw_date, d1, d2, d3, total, data_source_id, source_hash, imported_at) VALUES (?, ?, 3, 3, 3, 9, ?, ?, ?)').bind('0198840', '2026-12-01', src, 'x40', '2000-01-01T00:00:00.000Z').run();
    const adv2 = await advanceForecasts(actor, new Date().toISOString());
    expect(adv2.voided).toBe(1);
    expect(adv2.scored).toBe(0);
    const board = (await loadState<Board>(env.DB, 'board'))!;
    expect(board.scored).toBe(1);
    expect(board.voided).toBe(1);

    // Xung đột: giữ số chính thức ⇒ kỳ được sửa và xác minh, có audit.
    const sh = await api('/bingo18/source-health', { token: VIEWER });
    expect(sh.status).toBe(200);
    expect(sh.body.data.conflicts).toHaveLength(1);
    expect(sh.body.data.events.length).toBeGreaterThanOrEqual(1);
    expect((await api('/bingo18/conflicts/0198835/resolve', { body: { keep: 'official' }, token: VIEWER })).status).toBe(403);
    expect((await api('/bingo18/conflicts/0198835/resolve', { body: { keep: 'official' } })).status).toBe(200);
    const d35 = await env.DB.prepare("SELECT d1, verification_status FROM bingo18_draws WHERE draw_code = '0198835'").first<{ d1: number; verification_status: string }>();
    expect(d35!.verification_status).toBe('verified');
    expect((await api('/bingo18/conflicts/0198835/resolve', { body: { keep: 'official' } })).status).toBe(404);

    // API dự báo cho người xem: lý thuyết đang hiển thị, có xếp hạng và dữ liệu nguồn.
    const fc = await api('/bingo18/forecast', { token: VIEWER });
    expect(fc.status).toBe(200);
    expect(fc.body.data.headline).toMatch(/DÙNG XÁC SUẤT LÝ THUYẾT/);
    expect(fc.body.data.forecast.targetCode).toBe('0198841');
    expect(fc.body.data.markets.display.bsd.big).toBeCloseTo(81 / 216, 9);
    expect(fc.body.data.leaderboard).toHaveLength(9);
    expect(fc.body.data.counts).toMatchObject({ scored: 1, voided: 1 });
    expect(fc.body.data.data.source.enabled).toBe(true);
    const hist = await api('/bingo18/forecast/history?page_size=5', { token: VIEWER });
    expect(hist.body.data[0].targetCode).toBe('0198841');
    expect(hist.body.meta.total).toBeGreaterThanOrEqual(3);
    const rng = await api('/bingo18/forecast/rng', { token: VIEWER });
    expect(rng.status).toBe(200);
    expect(rng.body.data.report.verdict).toBe('insufficient');
  });

  it('Nhịp đọc: phút +2 và +5 sau giờ quay, tối đa 2 lần/kỳ; bị chặn thì tạm dừng 1 giờ', async () => {
    await seedHistory();
    await cloudOn();
    const firstId = (await env.DB.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM bingo18_source_health').first<{ m: number }>())!.m;
    // Trang hợp lệ nhưng không có kỳ mới (ngày tương lai bị bỏ qua) ⇒ trạng thái no_new.
    const noNew = page(200, '<html><table><tr><td><a href="#">01/01/2099</a><div><a href="#">#0999999</a></div></td><td><span class="bong_tron_bingo small">1</span><span class="bong_tron_bingo small">2</span><span class="bong_tron_bingo small">3</span></td><td>6</td></tr></table></html>');
    const day = '2026-12-01';
    // Kỳ quay 08:29 (lịch 06:05 + 6k).
    expect((await maybeScrape(actor, vn(day, '08:30:30'), 'cron', noNew)).code).toBe('off_window');
    expect((await maybeScrape(actor, vn(day, '08:31:00'), 'cron', noNew)).ran).toBe(true);
    expect((await maybeScrape(actor, vn(day, '08:32:00'), 'cron', noNew)).reason).toMatch(/thử lại/);
    expect((await maybeScrape(actor, vn(day, '08:34:00'), 'cron', noNew)).ran).toBe(true);
    expect((await maybeScrape(actor, vn(day, '08:34:30'), 'cron', noNew)).reason).toMatch(/đọc đủ/);
    expect((await maybeScrape(actor, vn(day, '05:59:00'), 'cron', noNew)).code).toBe('off_window');
    // Thủ công: giãn cách 60 giây.
    expect((await maybeScrape(actor, vn(day, '08:34:40'), 'manual', noNew)).ran).toBe(true);
    expect((await maybeScrape(actor, vn(day, '08:35:10'), 'manual', noNew)).code).toBe('too_soon');
    // Bị chặn ⇒ tạm dừng 1 giờ, kể cả kỳ sau.
    const blocked = await maybeScrape(actor, vn(day, '08:37:00'), 'cron', page(403, ''));
    expect(blocked).toMatchObject({ ran: true, status: 'blocked' });
    expect((await maybeScrape(actor, vn(day, '08:43:00'), 'cron', noNew)).code).toBe('paused');
    expect((await maybeScrape(actor, vn(day, '09:36:59'), 'cron', noNew)).code).toBe('paused');
    expect((await maybeScrape(actor, vn(day, '09:37:01'), 'cron', noNew)).ran).toBe(true);
    const { results } = await env.DB.prepare('SELECT status FROM bingo18_source_health WHERE id > ? ORDER BY id').bind(firstId).all<{ status: string }>();
    expect(results.map((r) => r.status)).toEqual(['no_new', 'no_new', 'no_new', 'blocked', 'no_new']);
  });

  it('Quyền: người xem chỉ đọc; tắt nguồn thì "Lấy kết quả ngay" không gọi mạng', async () => {
    expect((await api('/bingo18/forecast', { token: null })).status).toBe(401);
    expect((await api('/bingo18/fetch-now', { body: {}, token: VIEWER })).status).toBe(403);
    expect((await api('/bingo18/source-settings', { method: 'PUT', body: { enabled: false }, token: VIEWER })).status).toBe(403);
    expect((await api('/bingo18/source-settings', { method: 'PUT', body: { enabled: false } })).status).toBe(200);
    const r = await api('/bingo18/fetch-now', { body: {} });
    expect(r.status).toBe(200);
    expect(r.body.data.scrape).toMatchObject({ ran: false, code: 'disabled' });
    const audit = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'bingo18.source_settings'").first<{ n: number }>();
    expect(audit!.n).toBe(1);
    expect((await api('/bingo18/conflicts/12/resolve', { body: { keep: 'official' } })).status).toBe(422);
  });

  it('Bộ thu Windows: chỉ token bộ thu được nạp; nạp trang, khoá dự báo, báo tạm dừng khi bị từ chối', async () => {
    await seedHistory();
    await env.DB.prepare("UPDATE app_settings SET value_json = '{\"enabled\":true}' WHERE key = 'bingo18_source_official'").run();
    const ingest = (body: unknown, token: string | null = INGEST) => api('/bingo18/ingest', { body, token });
    // Mã kỳ chưa có trong hệ thống (0199933 → 0199938).
    const html = `<html>${VIETLOTT_BINGO_TABLE.replace(/01988(3[0-9])/g, '01999$1')}</html>`;
    // Mặc định máy chủ không tự đọc vietlott.vn.
    expect((await maybeScrape(actor, vn('2026-12-01', '08:31:00'), 'cron', page())).code).toBe('collector');
    // Sai token, token quản trị, token người xem: đều 401.
    expect((await ingest({ http_status: 200, html }, null)).status).toBe(401);
    expect((await ingest({ http_status: 200, html }, 'x'.repeat(40))).status).toBe(401);
    expect((await ingest({ http_status: 200, html }, ADMIN)).status).toBe(401);
    expect((await ingest({ http_status: 200, html }, VIEWER)).status).toBe(401);
    // Token bộ thu không dùng được cho API khác.
    expect((await api('/bingo18/forecast', { token: INGEST })).status).toBe(401);
    expect((await ingest({ http_status: 200 })).status).toBe(422);

    const r1 = await ingest({ http_status: 200, html, fetched_at: new Date().toISOString() });
    expect(r1.status).toBe(200);
    expect(r1.body.data).toMatchObject({ status: 'ok', latestCode: '0199938', pause: false, fresh: true, inserted: 6 });
    expect(r1.body.data.advance.locked).toBe('0199939');
    const r2 = await ingest({ http_status: 200, html });
    expect(r2.body.data).toMatchObject({ status: 'no_new', fresh: false });
    const r3 = await ingest({ http_status: 403, html: '' });
    expect(r3.body.data).toMatchObject({ status: 'blocked', pause: true });
    const r4 = await ingest({ http_status: null, html: '', error: 'ETIMEDOUT' });
    expect(r4.body.data.status).toBe('network_error');
    const h = await env.DB.prepare("SELECT source, status FROM bingo18_source_health WHERE source LIKE '%bộ thu%' ORDER BY id").all<{ source: string; status: string }>();
    expect(h.results.map((x) => x.status)).toEqual(['ok', 'no_new', 'blocked', 'network_error']);
    const fc = await api('/bingo18/forecast', { token: VIEWER });
    expect(fc.body.data.data.collector).toMatchObject({ status: 'network_error' });
    expect(fc.body.data.data.source.cloud).toBe(false);
  });

  it('Nút "Lấy kết quả ngay": xếp yêu cầu, bộ thu hỏi thấy, gửi trang, yêu cầu xong kèm kết quả', async () => {
    await seedHistory();
    await env.DB.prepare("UPDATE app_settings SET value_json = '{\"enabled\":true}' WHERE key = 'bingo18_source_official'").run();
    const poll = (token: string = INGEST) => api('/bingo18/ingest/pending', { token });
    expect((await poll(ADMIN)).status).toBe(401);
    expect((await api('/bingo18/fetch-now', { body: {}, token: VIEWER })).status).toBe(403);
    const q1 = await api('/bingo18/fetch-now', { body: {} });
    expect(q1.status).toBe(202);
    expect(q1.body.data).toMatchObject({ queued: true, collector: { pending: true } });
    const reqAt = q1.body.data.collector.request.requestedAt;
    // Bấm lại trong lúc chờ: gộp vào yêu cầu cũ.
    expect((await api('/bingo18/fetch-now', { body: {} })).body.data.collector.request.requestedAt).toBe(reqAt);
    const p = await poll();
    expect(p.status).toBe(200);
    expect(p.body.data.pending).toBe(true);
    // Nhịp tim ⇒ bộ thu được coi là đang hoạt động.
    expect((await api('/bingo18/fetch-status', { token: VIEWER })).body.data.online).toBe(true);
    const html = `<html>${VIETLOTT_BINGO_TABLE.replace(/01988(3[0-9])/g, '01977$1')}</html>`;
    expect((await api('/bingo18/ingest', { body: { http_status: 200, html }, token: INGEST })).status).toBe(200);
    const st = (await api('/bingo18/fetch-status', { token: VIEWER })).body.data;
    expect(st.pending).toBe(false);
    expect(st.request).toMatchObject({ requestedAt: reqAt, result: { status: expect.any(String) } });
    expect(st.request.fulfilledAt).not.toBeNull();
    expect(st.lastDraw.code).toMatch(/^[0-9]{7}$/);
    expect((await poll()).body.data.pending).toBe(false);
  });
});
