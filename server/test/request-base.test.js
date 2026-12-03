import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ldl-rqbase-'));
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

test('request (Base style): approver chain and unread in the list, filters, duplicate, links, tasks, comment lock, followers, reminder, direct request', async () => {
  const admin = await login('admin');
  const pl = await login('phuonglinh');
  const kd = await login('truongkd');
  const hr = await login('chilan');

  // đề xuất trực tiếp: không thuộc nhóm, người tạo tự chọn người duyệt
  const d = await pl.send('/requests', { direct: 1, title: 'Xin mua bút', content: 'Cần 2 hộp bút', approvers: kd.user.id });
  assert.equal(d.status, 201, JSON.stringify(d.data));
  assert.equal(d.data.group_id, null);
  assert.equal(d.data.approvers[0].user_id, kd.user.id);

  // danh sách: chuỗi người duyệt + chấm chưa đọc (kd vừa nhận thông báo)
  const list = (await kd.get('/requests?box=to_me')).data.items;
  const row = list.find((x) => x.id === d.data.id);
  assert.deepEqual(row.approver_chain.map((a) => [a.id, a.status]), [[kd.user.id, 'pending']]);
  assert.equal(row.unread, true);
  await kd.get(`/requests/${d.data.id}`);
  assert.equal((await kd.get('/requests?box=to_me')).data.items.find((x) => x.id === d.data.id).unread, false);
  assert.ok((await kd.get('/requests?scope=direct')).data.items.some((x) => x.id === d.data.id));
  assert.ok((await kd.get('/requests?handled=todo')).data.items.some((x) => x.id === d.data.id));

  // nhắc duyệt: 1 lần / giờ, chỉ người tạo / quản trị viên
  assert.equal((await kd.post(`/requests/${d.data.id}/remind`)).status, 403);
  assert.equal((await pl.post(`/requests/${d.data.id}/remind`)).status, 200);
  assert.equal((await pl.post(`/requests/${d.data.id}/remind`)).status, 400);

  // nhân bản → bản nháp mới của người nhân bản
  const dup = await pl.post(`/requests/${d.data.id}/duplicate`);
  assert.equal(dup.status, 201);
  const dq = (await pl.get(`/requests/${dup.data.id}`)).data;
  assert.equal(dq.status, 'draft');
  assert.equal(dq.content, 'Cần 2 hộp bút');

  // liên kết hai chiều; không liên kết được đề xuất mình không xem được
  assert.equal((await pl.post(`/requests/${d.data.id}/links`, { linked: `#${dup.data.id}` })).status, 200);
  assert.equal((await pl.get(`/requests/${dup.data.id}`)).data.links[0].id, d.data.id);
  const hrOnly = (await hr.send('/requests', { direct: 1, title: 'Riêng HR', approvers: admin.user.id })).data.id;
  assert.equal((await pl.post(`/requests/${d.data.id}/links`, { linked: String(hrOnly) })).status, 400);

  // công việc từ đề xuất → Wework
  const t = await pl.post(`/requests/${d.data.id}/tasks`, { title: 'Mua bút ở VPP Hồng Hà', due_date: '2027-01-10' });
  assert.equal(t.status, 201, JSON.stringify(t.data));
  assert.equal((await pl.get(`/requests/${d.data.id}`)).data.tasks[0].title, 'Mua bút ở VPP Hồng Hà');

  // khoá thảo luận
  assert.equal((await kd.post(`/requests/${d.data.id}/lock-comments`)).status, 403);
  assert.equal((await pl.post(`/requests/${d.data.id}/lock-comments`)).data.locked, true);
  assert.equal((await kd.send(`/requests/${d.data.id}/comments`, { content: 'ok' })).status, 403);

  // thêm người theo dõi
  assert.equal((await pl.post(`/requests/${d.data.id}/followers`, { user_ids: [hr.user.id] })).data.added, 1);
  assert.equal((await hr.get(`/requests/${d.data.id}`)).status, 200);
  assert.equal((await hr.post(`/requests/${d.data.id}/followers`, { user_ids: [admin.user.id] })).status, 403);

  // duyệt xong → bộ lọc "đã xử lý" + kết quả
  await kd.post(`/requests/${d.data.id}/decide`, { action: 'approve' });
  assert.ok((await kd.get('/requests?handled=done&result=approved')).data.items.some((x) => x.id === d.data.id));
});
