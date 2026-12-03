import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ldl-timeoff-'));
process.env.JWT_SECRET = 'test-secret';
const { initNode } = await import('../src/node.js');
const { createApp } = await import('../src/app.js');

let app;
const base = 'http://test.local/api';
before(async () => {
  await initNode({ dataDir: tmp, reset: true });
  app = createApp();
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function tokenOf(username) {
  const res = await app.fetch(new Request(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: '123456' }) }));
  return (await res.json()).token;
}

async function login(username, password = '123456') {
  const res = await app.fetch(new Request(`${base}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }),
  }));
  assert.equal(res.status, 200, `login ${username}`);
  const { token, user } = await res.json();
  const call = async (method, url, body) => {
    const opts = { method, headers: { Authorization: `Bearer ${token}` } };
    if (body) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const r = await app.fetch(new Request(base + url, opts));
    return { status: r.status, data: await r.json() };
  };
  const send = async (url, fields) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, String(v));
    const r = await app.fetch(new Request(base + url, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd }));
    return { status: r.status, data: await r.json() };
  };
  return { user, send, del: (u) => call('DELETE', u), get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), put: (u, b) => call('PUT', u, b) };
}

test('timeoff v2: leave groups with shifts, funds deducted in order, balance limit, group rules, overlap and ledger', async () => {
  const admin = await login('admin');
  const pl = await login('phuonglinh');
  const kd = await login('truongkd');
  const kdId = kd.user.id;

  const cfg = (await admin.get('/timeoff/config')).data;
  assert.deepEqual(cfg.funds.map((f) => f.code), ['PN', 'NB']);
  assert.equal(cfg.types.length, 5);
  const [am, pm] = cfg.shifts;
  assert.equal(am.start_time, '08:00');
  // nhóm nghỉ phép cũ được gắn cấu hình mặc định (trừ quỹ PN)
  assert.ok(cfg.groups.some((g) => g.name === 'Đề xuất nghỉ phép' && g.funds[0] === 'PN'));
  // chỉ quản trị viên cấu hình
  assert.equal((await pl.put('/timeoff/shifts', { items: [] })).status, 403);

  const gid = (await admin.post('/request-groups', { name: 'Nghỉ phép theo ca', category: 'Hành chính - Nhân sự', flow: 'sequential', custom_approvers: true,
    fields: [{ key: 'reason', label: 'Lý do', type: 'textarea', required: true }] })).data.id;
  const pol = await admin.put(`/timeoff/policies/${gid}`, { type_id: cfg.types[0].id, funds: ['PN', 'NB'], limit_balance: true, rule_mode: 'block' });
  assert.equal(pol.status, 200, JSON.stringify(pol.data));
  assert.deepEqual(pol.data.funds, ['PN', 'NB']);

  // quỹ 2027: PN cấp 1 ngày, NB +1 ngày (bắt buộc lý do)
  assert.equal((await admin.put('/timeoff/quota', { user_id: pl.user.id, year: 2027, days: 1, fund: 'PN' })).status, 200);
  assert.equal((await admin.post('/timeoff/adjust', { user_id: pl.user.id, year: 2027, fund: 'NB', delta: 1 })).status, 400);
  assert.equal((await admin.post('/timeoff/adjust', { user_id: pl.user.id, year: 2027, fund: 'NB', delta: 1, note: 'Làm thêm ngày lễ' })).status, 200);
  assert.equal((await pl.post('/timeoff/adjust', { user_id: pl.user.id, year: 2027, fund: 'NB', delta: 5, note: 'x' })).status, 403);

  const leave = (items, extra = {}) => pl.send('/requests', { group_id: gid, data: JSON.stringify({ reason: 'Việc gia đình', items, ...extra }), approvers: kdId });

  // Thứ 6 05/03 cả ngày + Thứ 7 06/03 (không có ca → bỏ qua) + Thứ 2 08/03 ca sáng = 1,5 ngày: PN 1 rồi NB 0,5
  const a = await leave([{ date: '2027-03-05', shifts: [] }, { date: '2027-03-06' }, { date: '2027-03-08', shifts: [am.id] }]);
  assert.equal(a.status, 201, JSON.stringify(a.data));
  assert.equal(a.data.data.leave.days, 1.5);
  assert.deepEqual(a.data.data.leave.alloc, { PN: 1, NB: 0.5 });
  assert.deepEqual(a.data.data.leave.items.map((i) => i.date), ['2027-03-05', '2027-03-08']);

  // trùng ngày / ca với đơn đang chờ duyệt → chặn; ca chiều cùng ngày thì không trùng (lấy nốt 0,5 NB), sau đó hết số dư
  assert.match((await leave([{ date: '2027-03-05', shifts: [am.id] }])).data.error, /đã có đơn nghỉ/);
  const c = await leave([{ date: '2027-03-08', shifts: [pm.id] }]);
  assert.deepEqual(c.data.data.leave.alloc, { NB: 0.5 });
  assert.match((await leave([{ date: '2027-03-09' }])).data.error, /Vượt số dư quỹ/);
  assert.match((await leave([])).data.error, /chọn ngày nghỉ/);

  // luật nhóm: tối đa 1 ngày / đơn — "chặn" thì báo lỗi, "cảnh báo" thì vẫn gửi và ghi cảnh báo
  await admin.put(`/timeoff/policies/${gid}`, { type_id: cfg.types[0].id, funds: ['PN', 'NB'], limit_balance: false, rule_mode: 'block', max_days: 1 });
  const twoDays = [{ date: '2027-04-05' }, { date: '2027-04-06' }];
  assert.match((await leave(twoDays)).data.error, /Tối đa 1 ngày/);
  await admin.put(`/timeoff/policies/${gid}`, { type_id: cfg.types[0].id, funds: ['PN', 'NB'], limit_balance: false, rule_mode: 'warn', max_days: 1 });
  const w = await leave(twoDays);
  assert.equal(w.status, 201);
  assert.match(w.data.data.leave.warnings.join(' '), /Tối đa 1 ngày/);
  assert.equal(w.data.data.leave.alloc.PN, 2); // không giới hạn số dư: phần thiếu trừ vào quỹ đầu tiên (âm)

  // duyệt đơn đầu → số dư, bảng công (08/03 nghỉ buổi sáng), quỹ phép nhân viên
  assert.equal((await kd.post(`/requests/${a.data.id}/decide`, { action: 'approve' })).status, 200);
  const s = (await pl.get('/timeoff/summary?year=2027')).data;
  const fund = (code) => s.funds.find((f) => f.code === code);
  assert.deepEqual([fund('PN').total, fund('PN').used, fund('PN').pending], [1, 1, 2]);
  assert.deepEqual([fund('NB').total, fund('NB').used, fund('NB').remaining], [1, 0.5, 0.5]);
  assert.ok(s.groups.some((g) => g.id === gid));
  const m = (await pl.get('/checkin/month?month=2027-03')).data;
  assert.equal(m.days.find((d) => d.date === '2027-03-08').leave.session, 'am');
  assert.equal(m.days.find((d) => d.date === '2027-03-05').leave.session, 'full');
  const b = (await admin.get('/timeoff/balances?year=2027')).data;
  assert.deepEqual(b.items.find((u) => u.id === pl.user.id).funds.NB, { granted: 0, adjusted: 1, total: 1, used: 0.5, pending: 0.5, remaining: 0.5 });
  const led = (await pl.get('/timeoff/ledger?year=2027')).data.items;
  assert.deepEqual(led.map((x) => `${x.kind}:${x.code}:${x.delta}`).sort(), ['adjust:NB:1', 'grant:PN:1', 'request:NB:-0.5', 'request:PN:-1']);
  assert.equal((await pl.get(`/timeoff/ledger?year=2027&user_id=${admin.user.id}`)).status, 403);

  // form tạo đơn nhận cấu hình nghỉ + ca làm của nhóm
  const g = (await pl.get(`/request-groups/${gid}`)).data;
  assert.equal(g.leave.rule_mode, 'warn');
  assert.equal(g.shifts.length, 2);
});

test('timeoff T2: proxy leave, HR confirmation, cancel permissions, month lock, all-requests list, export and reminders', async () => {
  const admin = await login('admin');
  const hr = await login('chilan');
  const pl = await login('phuonglinh');
  const kd = await login('truongkd');
  const gid = (await admin.post('/request-groups', { name: 'Công tác (thử)', category: 'Nghỉ phép & công tác', flow: 'sequential', custom_approvers: true,
    fields: [{ key: 'reason', label: 'Lý do', type: 'textarea', required: true }] })).data.id;
  assert.equal((await admin.put(`/timeoff/policies/${gid}`, { type_id: 3, funds: [], confirm: true, allow_proxy: true })).status, 200);
  const send = (who, items, extra = {}) => who.send('/requests', { group_id: gid, data: JSON.stringify({ reason: 'Đi NPP', items }), approvers: admin.user.id, ...extra });

  // tạo hộ: quản lý cho cấp dưới được, nhân viên cho quản lý thì không
  const p = await send(kd, [{ date: '2027-06-07' }], { on_behalf_of: pl.user.id });
  assert.equal(p.status, 201, JSON.stringify(p.data));
  assert.equal(p.data.creator_id, pl.user.id);
  assert.equal(p.data.data.leave.proxy_by.id, kd.user.id);
  assert.equal((await send(pl, [{ date: '2027-06-08' }], { on_behalf_of: kd.user.id })).status, 403);
  // nhân sự xem được đơn nghỉ của người khác
  assert.equal((await hr.get(`/requests/${p.data.id}`)).status, 200);

  // quyền huỷ: mặc định người tạo được, quản lý trực tiếp thì không — bật trong cài đặt
  const c1 = (await send(pl, [{ date: '2027-06-09' }])).data;
  assert.equal((await kd.post(`/requests/${c1.id}/cancel`)).status, 403);
  const st = (await admin.get('/timeoff/settings')).data;
  await admin.put('/timeoff/settings', { ...st, cancel_roles: { ...st.cancel_roles, manager: true } });
  assert.equal((await kd.post(`/requests/${c1.id}/cancel`)).status, 200);

  // duyệt → chờ nhân sự xác nhận
  assert.equal((await admin.post(`/requests/${p.data.id}/decide`, { action: 'approve' })).status, 200);
  const toConfirm = (await hr.get('/timeoff/requests?role=confirm')).data;
  assert.ok(toConfirm.items.some((x) => x.id === p.data.id && x.stage === 'to_confirm'));
  assert.equal((await pl.post(`/timeoff/requests/${p.data.id}/confirm`, {})).status, 403);
  assert.equal((await hr.get(`/requests/${p.data.id}`)).data.leave_state.can_confirm, true);
  assert.equal((await hr.post(`/timeoff/requests/${p.data.id}/confirm`, { note: 'Đã đối chiếu' })).status, 200);
  assert.equal((await hr.post(`/timeoff/requests/${p.data.id}/confirm`, {})).status, 400);
  const mine = (await pl.get('/timeoff/requests?role=mine')).data;
  assert.equal(mine.items.find((x) => x.id === p.data.id).stage, 'confirmed');
  // nhân viên (kể cả quản lý trực tiếp) chỉ thấy đơn của mình / đơn mình duyệt, theo dõi; quản trị HRM thấy tất cả
  assert.equal((await kd.get('/timeoff/requests?role=managed')).data.items.length, 0);
  assert.ok((await hr.get('/timeoff/requests')).data.items.some((x) => x.user_id === pl.user.id));
  assert.equal((await pl.get('/timeoff/requests')).data.items.some((x) => x.user_id === kd.user.id), false);

  // khoá kỳ 06/2027: không tạo / huỷ / duyệt đơn có ngày trong kỳ
  const open = (await send(pl, [{ date: '2027-06-21' }])).data;
  assert.equal((await pl.post('/timeoff/locks', { month: '2027-06' })).status, 403);
  assert.equal((await admin.post('/timeoff/locks', { month: '2027-06' })).status, 200);
  assert.equal((await send(pl, [{ date: '2027-06-22' }])).status, 423);
  assert.equal((await pl.post(`/requests/${open.id}/cancel`)).status, 423);
  assert.equal((await admin.post(`/requests/${open.id}/decide`, { action: 'approve' })).status, 423);
  assert.equal((await send(pl, [{ date: '2027-07-05' }])).status, 201);

  // nhắc duyệt: admin đang chờ duyệt đơn 21/06 và 05/07
  const rm = (await hr.post('/timeoff/remind', { kind: 'approve' })).data;
  assert.ok(rm.people >= 1 && rm.requests >= 2);
  assert.equal((await pl.post('/timeoff/remind', { kind: 'approve' })).status, 403);

  // xuất Excel theo ca / tổng hợp
  const res = await app.fetch(new Request(`${base}/timeoff/export?kind=shift&from=2027-06-01&to=2027-06-30`, { headers: { Authorization: `Bearer ${await tokenOf('chilan')}` } }));
  const text = await res.text();
  assert.match(text, /Ngày,"Ca","Số công"|"Ngày","Ca","Số công"/);
  assert.match(text, /07\/06\/2027","Cả ngày"/);
});

test('timeoff T3: actual hours (night shift), paid / unpaid days on the timesheet, reports by type / group / person; request comment reactions', async () => {
  const admin = await login('admin');
  const hr = await login('chilan');
  const pl = await login('phuonglinh');
  const gid = (await admin.post('/request-groups', { name: 'Nghỉ không lương (thử)', category: 'Nghỉ phép & công tác', flow: 'sequential', custom_approvers: true,
    fields: [{ key: 'reason', label: 'Lý do', type: 'textarea' }] })).data.id;
  await admin.put(`/timeoff/policies/${gid}`, { type_id: 4, funds: [], paid: false });
  const send = (items) => pl.send('/requests', { group_id: gid, data: JSON.stringify({ items }), approvers: admin.user.id });

  // giờ thực tế 08:00–10:00 = 0,25 ngày; ca đêm 18:00 → 06:00 (cả Chủ nhật vẫn tính vì tự nhập giờ)
  const a = await send([{ date: '2027-08-02', custom: { from: '08:00', to: '10:00' } }, { date: '2027-08-08', custom: { from: '18:00', to: '06:00' } }]);
  assert.equal(a.status, 201, JSON.stringify(a.data));
  assert.deepEqual(a.data.data.leave.items.map((i) => i.value), [0.25, 1]);
  // trùng giờ với đơn đang chờ → chặn; giờ khác cùng ngày thì được
  assert.match((await send([{ date: '2027-08-02', custom: { from: '09:00', to: '11:00' } }])).data.error, /đã có đơn nghỉ/);
  assert.equal((await send([{ date: '2027-08-02', custom: { from: '13:00', to: '15:00' } }])).status, 201);
  await admin.post(`/requests/${a.data.id}/decide`, { action: 'approve' });

  const m = (await pl.get('/checkin/month?month=2027-08')).data;
  assert.equal(m.summary.leave_unpaid, 0.25);
  assert.equal(m.summary.leave_paid, 0);

  const rep = (await hr.get('/timeoff/report?from=2027-08-01&to=2027-08-31')).data;
  const g = rep.by_group.find((x) => x.key === gid);
  assert.deepEqual([g.requests, g.approved, g.pending, g.days, g.unpaid, g.paid], [2, 1, 1, 1.25, 1.25, 0]);
  assert.equal(rep.by_user.find((x) => x.key === pl.user.id).days, 1.25);
  assert.equal(rep.by_day['2027-08-02'], 0.25);

  // cảm xúc trên bình luận đề xuất
  const cm = (await pl.send(`/requests/${a.data.id}/comments`, { content: 'Cảm ơn anh' })).data;
  assert.equal((await admin.post(`/requests/${a.data.id}/comments/${cm.id}/react`, { emoji: 'love' })).status, 200);
  assert.equal((await admin.post(`/requests/${a.data.id}/comments/${cm.id}/react`, { emoji: 'xyz' })).status, 400);
  const list = (await pl.get(`/requests/${a.data.id}/comments`)).data;
  assert.deepEqual(list.find((x) => x.id === cm.id).reactions.map((r) => r.emoji), ['love']);
});

test('timeoff: groups counted as work time (business trip) show as worked on the timesheet, not leave', async () => {
  const admin = await login('admin');
  const pl = await login('phuonglinh');
  const gid = (await admin.post('/request-groups', { name: 'Phiếu công tác (thử)', category: 'Nghỉ phép & công tác', flow: 'sequential', custom_approvers: true, fields: [] })).data.id;
  assert.equal((await admin.put(`/timeoff/policies/${gid}`, { type_id: 3, funds: [], work_time: true })).data.work_time, true);
  const a = (await pl.send('/requests', { group_id: gid, data: JSON.stringify({ items: [{ date: '2027-09-06' }] }), approvers: admin.user.id })).data;
  await admin.post(`/requests/${a.id}/decide`, { action: 'approve' });
  const m = (await pl.get('/checkin/month?month=2027-09')).data;
  assert.equal(m.days.find((d) => d.date === '2027-09-06').status, 'work_out');
  assert.equal(m.summary.worked, 1);
  assert.equal(m.summary.leave, 0);
});

test('timeoff: Saturday morning only — a Saturday counts 0.5 day (morning shift), the afternoon shift is not offered', async () => {
  const admin = await login('admin');
  const pl = await login('phuonglinh');
  const st = (await admin.get('/timeoff/settings')).data;
  assert.equal((await admin.put('/timeoff/settings', { ...st, saturday: 'am' })).data.saturday, 'am');
  const gid = (await admin.post('/request-groups', { name: 'Nghỉ thứ 7 (thử)', category: 'Nghỉ phép & công tác', flow: 'sequential', custom_approvers: true, fields: [] })).data.id;
  await admin.put(`/timeoff/policies/${gid}`, { type_id: 5, funds: [] });
  const g = (await pl.get(`/request-groups/${gid}`)).data;
  assert.equal(g.leave.saturday, 'am');
  const [am, pm] = g.shifts;
  const send = (items) => pl.send('/requests', { group_id: gid, data: JSON.stringify({ items }), approvers: admin.user.id });
  // Thứ 6 cả ngày + Thứ 7 (chỉ sáng) = 1,5 ngày
  const a = (await send([{ date: '2027-10-01' }, { date: '2027-10-02' }])).data;
  assert.equal(a.data.leave.days, 1.5);
  assert.deepEqual(a.data.leave.items.map((i) => [i.date, i.value, i.shifts]), [['2027-10-01', 1, []], ['2027-10-02', 0.5, [am.id]]]);
  // chỉ chọn ca chiều Thứ 7 → không có ca → báo chọn ngày
  assert.match((await send([{ date: '2027-10-09', shifts: [pm.id] }])).data.error, /chọn ngày nghỉ/);
  await admin.put('/timeoff/settings', { ...st, saturday: 'off' });
});
