/**
 * LDL Timeoff v2 (PRD 2026-10-29, T1): đơn nghỉ = một đề xuất trong nhóm Request có cấu hình nghỉ (leave_policies).
 *
 * Dữ liệu một đơn (requests.data):
 *   - mới: items = [{ date, shifts: [id ca…] }]  (không chọn ca = cả ngày)
 *   - cũ:  from / to / session ("Buổi sáng" / "Buổi chiều" = nửa ngày cuối) / kind
 * Khi gửi, server tính và lưu data.leave = { items, days, from, to, paid, alloc: { mã quỹ: số ngày }, year, warnings }.
 * Số dư quỹ = cấp (sổ cái 'grant', chưa cấp thì số mặc định của quỹ) + điều chỉnh − Σ alloc của đơn đã duyệt.
 */
import { all, get, run, getSetting } from './db.js';
import { badRequest, HttpError } from './util.js';

const VN_OFFSET = 7 * 3600 * 1000;
export const vnToday = () => new Date(Date.now() + VN_OFFSET).toISOString().slice(0, 10);
const parseJson = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (d) => ISO.test(d || '') && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
export const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
const round2 = (n) => Math.round(n * 100) / 100;
const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase();

export const RULE_MODES = ['warn', 'block'];
export const SATURDAY_MODES = ['off', 'am', 'full'];
/** Ai được huỷ đơn nghỉ chưa duyệt xong (ma trận quyền "Huỷ đề xuất chưa được duyệt hoàn toàn"). */
export const CANCEL_ROLES = { admin: 'Quản trị viên', confirmer: 'Người xác nhận (nhân sự)', approver: 'Người duyệt', manager: 'Quản lý trực tiếp', creator: 'Người tạo' };
const CANCEL_DEFAULT = { admin: true, confirmer: true, approver: false, manager: false, creator: true };

export async function timeoffSettings() {
  const st = { group_id: null, annual_days: 12, count_saturday: false, cycle_start_day: 1, auto_deduct: true, confirm_after_end: false, ...parseJson((await getSetting('timeoff_settings')) || '{}', {}) };
  st.cancel_roles = { ...CANCEL_DEFAULT, ...(st.cancel_roles || {}) };
  // Thứ 7: 'off' = nghỉ, 'am' = chỉ làm ca sáng, 'full' = cả ngày (cài đặt cũ count_saturday → full)
  st.saturday = SATURDAY_MODES.includes(st.saturday) ? st.saturday : st.count_saturday ? 'full' : 'off';
  st.count_saturday = st.saturday !== 'off';
  st.confirm_after_end = !!st.confirm_after_end;
  if (!st.group_id) st.group_id = (await get("SELECT id FROM request_groups WHERE name = 'Đề xuất nghỉ phép'"))?.id ?? null;
  if (!st.early_group_id) st.early_group_id = (await get("SELECT id FROM request_groups WHERE name = 'Đề xuất đi muộn / về sớm'"))?.id ?? null;
  st.cycle_start_day = Math.min(28, Math.max(1, Number(st.cycle_start_day) || 1));
  st.auto_deduct = st.auto_deduct !== false;
  return st;
}

/** Nhóm nghỉ phép cũ (cài đặt Timeoff) chưa có cấu hình: tạo cấu hình mặc định (loại Nghỉ phép năm, trừ quỹ PN). */
async function ensureLegacyPolicy(st) {
  if (!st.group_id) return;
  if (await get('SELECT 1 FROM leave_policies WHERE group_id = ?', st.group_id)) return;
  if (!(await get('SELECT 1 FROM request_groups WHERE id = ?', st.group_id))) return;
  await run(`INSERT OR IGNORE INTO leave_policies(group_id, type_id, code, funds) VALUES (?, (SELECT id FROM leave_types ORDER BY sort, id LIMIT 1), 'PN', '["PN"]')`, st.group_id);
}

export function normalizePolicy(p) {
  if (!p) return null;
  return { ...p, paid: !!p.paid, funds: parseJson(p.funds || '[]', []).filter((x) => typeof x === 'string'), limit_balance: !!p.limit_balance,
    rule_mode: RULE_MODES.includes(p.rule_mode) ? p.rule_mode : 'warn', confirm: !!p.confirm, allow_proxy: !!p.allow_proxy, work_time: !!p.work_time };
}

export async function policyOf(groupId) {
  if (!groupId) return null;
  const st = await timeoffSettings();
  if (groupId === st.group_id) await ensureLegacyPolicy(st);
  return normalizePolicy(await get(`SELECT p.*, t.name AS type_name, t.color AS type_color FROM leave_policies p
    LEFT JOIN leave_types t ON t.id = p.type_id WHERE p.group_id = ?`, groupId));
}

/** Id các nhóm nghỉ (có cấu hình). */
export async function leaveGroupIds() {
  await ensureLegacyPolicy(await timeoffSettings());
  return (await all('SELECT group_id FROM leave_policies')).map((x) => x.group_id);
}

export const activeShifts = () => all('SELECT id, name, start_time, end_time, value FROM work_shifts WHERE active = 1 ORDER BY sort, start_time, id');

async function holidays() {
  const cat = parseJson((await getSetting('hrm_catalog')) || '{}', {});
  return new Set((cat.holidays || []).map((h) => h.date));
}

/** Ngày có ca: bỏ Chủ nhật, ngày lễ và Thứ 7 (trừ khi cài đặt tính Thứ 7). */
export function isLeaveDay(date, st, hol) {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  return dow !== 0 && (dow !== 6 || st.saturday !== 'off') && !hol.has(date);
}

/** Ca có trong ngày: Thứ 7 chỉ làm sáng → chỉ các ca bắt đầu trước 12:00. */
export function shiftsOfDay(date, st, shifts) {
  const sat = new Date(`${date}T00:00:00Z`).getUTCDay() === 6;
  return sat && st.saturday === 'am' ? shifts.filter((s) => s.start_time < '12:00') : shifts;
}

const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** Số giờ từ a đến b (qua nửa đêm nếu b ≤ a). */
export const spanHours = (a, b) => { const d = toMin(b) - toMin(a); return (d > 0 ? d : d + 1440) / 60; };
/** Khoảng phút trong ngày của một mục nghỉ (ca qua đêm tính tới 24:00). */
function itemRange(it, shiftsById) {
  if (it.custom) { const a = toMin(it.custom.from); const b = toMin(it.custom.to); return [[a, b > a ? b : 1440]]; }
  if (!it.shifts?.length) return [[0, 1440]];
  return it.shifts.map((id) => shiftsById.get(id)).filter(Boolean).map((s) => [toMin(s.start_time), toMin(s.end_time) > toMin(s.start_time) ? toMin(s.end_time) : 1440]);
}
const rangesOverlap = (x, y) => x.some(([a, b]) => y.some(([c, d]) => a < d && c < b));

const sessionOf = (shiftList) => {
  if (!shiftList.length) return 'full';
  const am = shiftList.every((s) => s.start_time < '12:00');
  const pm = shiftList.every((s) => s.start_time >= '12:00');
  return am ? 'am' : pm ? 'pm' : 'full';
};

/**
 * Ngày × ca của một đơn. Ngày không có ca bị bỏ qua. Mỗi ngày: value = Σ số công của ca chọn (tối đa 1).
 * Trả về [{ date, shifts: [id], value, session: 'full' | 'am' | 'pm' }] theo thứ tự ngày.
 */
export function expandLeave(data, ctx) {
  const { st, hol, shifts } = ctx;
  const byId = new Map(shifts.map((s) => [s.id, s]));
  const totalValue = shifts.reduce((n, s) => n + (s.value || 0), 0) || 1;
  const out = new Map();
  // không chọn ca = mọi ca có trong ngày (Thứ 7 chỉ làm sáng → chỉ ca sáng, 0,5 ngày); chọn ca không có trong ngày → bỏ qua ngày đó
  const push = (date, ids) => {
    if (!isLeaveDay(date, st, hol)) return;
    const avail = shiftsOfDay(date, st, shifts);
    const prev = out.get(date)?.shifts || [];
    const set = [...new Set([...prev, ...ids])].filter((id) => avail.some((s) => s.id === id));
    if (ids.length && !set.length && !prev.length) return;
    const list = set.length ? set.map((id) => byId.get(id)) : avail;
    const full = list.length === shifts.length;
    const value = full ? 1 : Math.min(1, list.reduce((n, s) => n + (s.value || 0), 0) / Math.max(1, totalValue));
    out.set(date, { date, shifts: full ? [] : list.map((s) => s.id), value: round2(value), session: sessionOf(full ? [] : list) });
  };
  // "Ca làm thực tế": tự nhập giờ (VD ca đêm 18:00 → 06:00 hôm sau); số công = số giờ ÷ giờ công chuẩn của một ngày (các ca tiêu chuẩn)
  const dayHours = shifts.reduce((n, s) => n + spanHours(s.start_time, s.end_time), 0) || 8;
  const pushCustom = (date, c) => {
    if (!isLeaveDay(date, st, hol) && !c.anyDay) return;
    const h = spanHours(c.from, c.to);
    out.set(date, { date, shifts: [], custom: { from: c.from, to: c.to }, value: round2(Math.min(1, h / dayHours)), session: c.to <= '13:00' && c.from < c.to ? 'am' : c.from >= '12:00' && c.from < c.to ? 'pm' : 'full' });
  };
  if (Array.isArray(data?.items)) {
    for (const it of data.items.slice(0, 120)) {
      if (!validDate(it?.date)) continue;
      if (it.custom && HM.test(it.custom.from || '') && HM.test(it.custom.to || '') && it.custom.from !== it.custom.to) { pushCustom(it.date, { ...it.custom, anyDay: true }); continue; }
      push(it.date, (Array.isArray(it.shifts) ? it.shifts : []).map(Number).filter(Number.isInteger));
    }
  } else if (validDate(data?.from)) {
    const from = data.from;
    const to = validDate(data.to) && data.to >= from ? data.to : from;
    const s = String(data.session || '').toLowerCase();
    const half = /sáng|sang|\bam\b|morning/.test(s) ? 'am' : /chiều|chieu|\bpm\b|afternoon/.test(s) ? 'pm' : null;
    for (let d = from, i = 0; d <= to && i < 400; d = addDays(d, 1), i++) {
      if (!isLeaveDay(d, st, hol)) continue;
      if (d === to && half) push(d, shifts.filter((x) => (half === 'am' ? x.start_time < '12:00' : x.start_time >= '12:00')).map((x) => x.id));
      else push(d, []);
    }
  }
  return [...out.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

export async function leaveContext() {
  return { st: await timeoffSettings(), hol: await holidays(), shifts: await activeShifts() };
}

/** Nhóm cũ có trường "Loại nghỉ": chỉ "Nghỉ phép năm" trừ quỹ, "Nghỉ không lương" không hưởng lương. */
function kindRule(kind) {
  if (!kind) return { funds: true, paid: true };
  const k = fold(kind);
  return { funds: /phep nam/.test(k), paid: !/khong luong/.test(k) };
}

// ---------------------------------------------------------------- khoá kỳ
export const lockedMonths = async () => new Set((await all('SELECT month FROM leave_locks')).map((x) => x.month));

/** Chặn thao tác trên đơn có ngày nghỉ trong kỳ đã khoá (423). */
export async function assertUnlocked(items, locked = null) {
  const set = locked || (await lockedMonths());
  const hit = [...new Set((items || []).map((i) => String(i.date).slice(0, 7)))].find((m) => set.has(m));
  if (hit) throw new HttpError(423, `Kỳ ${hit.slice(5)}/${hit.slice(0, 4)} đã khoá chốt công — liên hệ quản trị viên Timeoff để mở khoá`);
}

/** Dữ liệu nghỉ đã lưu trên một đề xuất (null nếu không phải đơn nghỉ). */
export function leaveOfRequest(q) {
  const d = parseJson(q?.data || '{}', {});
  return d.leave && Array.isArray(d.leave.items) ? d.leave : null;
}

// ---------------------------------------------------------------- quỹ
export const leaveFunds = () => all('SELECT * FROM leave_funds ORDER BY sort, id');

/** Đơn nghỉ (mọi nhóm nghỉ) dưới dạng bản ghi phẳng; `leave` = dữ liệu đã tính (đơn cũ tính lại khi đọc). */
export async function leaveRequests({ userId = null, statuses = ['approved', 'pending'], from = null, to = null, groupIds = null, ctx = null } = {}) {
  const ids = groupIds || (await leaveGroupIds());
  if (!ids.length) return [];
  const c = ctx || (await leaveContext());
  const where = [`q.group_id IN (SELECT value FROM json_each(?))`, `q.status IN (SELECT value FROM json_each(?))`];
  const params = [JSON.stringify(ids), JSON.stringify(statuses)];
  if (userId) { where.push('q.creator_id = ?'); params.push(userId); }
  const rows = await all(`SELECT q.id, q.group_id, q.title, q.status, q.data, q.creator_id, q.created_at, q.deadline_at, u.name, u.color, u.title AS user_title,
      d.name AS department_name, g.name AS group_name, p.type_id, p.color AS group_color, p.confirm AS confirm_required, p.work_time, t.name AS type_name, t.color AS type_color,
      lc.confirmed_at, cu.name AS confirmed_by_name
    FROM requests q JOIN users u ON u.id = q.creator_id LEFT JOIN departments d ON d.id = u.department_id
    LEFT JOIN request_groups g ON g.id = q.group_id LEFT JOIN leave_policies p ON p.group_id = q.group_id LEFT JOIN leave_types t ON t.id = p.type_id
    LEFT JOIN leave_confirmations lc ON lc.request_id = q.id LEFT JOIN users cu ON cu.id = lc.user_id
    WHERE ${where.join(' AND ')} ORDER BY q.created_at DESC`, ...params);
  const policies = new Map();
  const out = [];
  for (const q of rows) {
    const data = parseJson(q.data || '{}', {});
    let lv = data.leave;
    if (!lv || !Array.isArray(lv.items)) {
      if (!policies.has(q.group_id)) policies.set(q.group_id, await policyOf(q.group_id));
      lv = computeLeave(policies.get(q.group_id), data, c);
    }
    if (!lv.items.length) continue;
    if ((from && lv.to < from) || (to && lv.from > to)) continue;
    const single = lv.items.length === 1 ? lv.items[0] : null;
    out.push({ id: q.id, group_id: q.group_id, group_name: q.group_name, title: q.title, status: q.status, user_id: q.creator_id, name: q.name, color: q.color,
      user_title: q.user_title, department_name: q.department_name, type_id: q.type_id, type_name: q.type_name, color_type: q.group_color || q.type_color,
      kind: data.kind || q.type_name || q.group_name || 'Nghỉ phép', reason: data.reason || '', from: lv.from, to: lv.to, days: lv.days, items: lv.items,
      session: single ? single.session : (lv.items[lv.items.length - 1].session === 'full' ? 'full' : lv.items[lv.items.length - 1].session),
      paid: lv.paid !== false, alloc: lv.alloc || {}, year: lv.year, warnings: lv.warnings || [], created_at: q.created_at, deadline_at: q.deadline_at || null, proxy_by: lv.proxy_by || null,
      work_time: !!q.work_time, confirm_required: !!q.confirm_required, confirmed_at: q.confirmed_at || null, confirmed_by_name: q.confirmed_by_name || null });
  }
  return out;
}

/** Dữ liệu nghỉ của một đơn (chưa phân bổ quỹ khi không có số dư: alloc theo quỹ đầu tiên). */
function computeLeave(policy, data, ctx) {
  const items = expandLeave(data, ctx);
  const days = round2(items.reduce((n, i) => n + i.value, 0));
  const rule = kindRule(data.kind);
  const funds = policy && rule.funds ? policy.funds : [];
  return { items, days, from: items[0]?.date || null, to: items[items.length - 1]?.date || null, year: items[0] ? Number(items[0].date.slice(0, 4)) : null,
    paid: (policy ? policy.paid : true) && rule.paid, alloc: funds.length && days ? { [funds[0]]: days } : {} };
}

/** Số dư từng quỹ của một người trong năm: { code, name, granted, adjusted, total, used, pending, remaining }. */
export async function balancesOf(userId, year, { exclude = null, ctx = null } = {}) {
  const funds = (await leaveFunds()).filter((f) => f.active);
  const ledger = await all('SELECT fund_id, kind, SUM(delta) AS s, COUNT(*) AS n FROM leave_ledger WHERE user_id = ? AND year = ? GROUP BY fund_id, kind', userId, year);
  const reqs = (await leaveRequests({ userId, ctx })).filter((r) => r.year === year && r.id !== exclude);
  return funds.map((f) => {
    const g = ledger.find((x) => x.fund_id === f.id && x.kind === 'grant');
    const granted = g ? g.s : f.annual_days;
    const adjusted = ledger.filter((x) => x.fund_id === f.id && x.kind !== 'grant').reduce((n, x) => n + x.s, 0);
    const used = reqs.filter((r) => r.status === 'approved').reduce((n, r) => n + (r.alloc[f.code] || 0), 0);
    const pending = reqs.filter((r) => r.status === 'pending').reduce((n, r) => n + (r.alloc[f.code] || 0), 0);
    const total = round2(granted + adjusted);
    return { fund_id: f.id, code: f.code, name: f.name, granted: round2(granted), adjusted: round2(adjusted), total, used: round2(used), pending: round2(pending), remaining: round2(total - used) };
  });
}

/** Chu kỳ tháng chứa `date` (bắt đầu từ ngày cycle_start_day). */
export function cycleOf(date, startDay = 1) {
  const [y, m, d] = date.split('-').map(Number);
  const startMonth = d >= startDay ? new Date(Date.UTC(y, m - 1, startDay)) : new Date(Date.UTC(y, m - 2, startDay));
  const start = startMonth.toISOString().slice(0, 10);
  const next = new Date(Date.UTC(startMonth.getUTCFullYear(), startMonth.getUTCMonth() + 1, startDay));
  return { start, end: addDays(next.toISOString().slice(0, 10), -1) };
}

const fmt = (d) => d.split('-').reverse().join('/');
const num = (n) => String(round2(n)).replace('.', ',');

/**
 * Tính đơn nghỉ khi gửi: ngày × ca, phân bổ quỹ (tự động trừ theo thứ tự quỹ của nhóm), kiểm tra luật.
 * Trùng ngày / ca với đơn khác đang chờ hoặc đã duyệt và vượt số dư (nhóm bật limit_balance) luôn bị chặn;
 * các luật khác chặn hoặc chỉ cảnh báo theo rule_mode.
 * strict = false (lưu nháp): chỉ tính, không kiểm tra.
 */
export async function prepareLeave(policy, data, { userId, requestId = null, strict = true, today = vnToday() } = {}) {
  const ctx = await leaveContext();
  const base = computeLeave(policy, data, ctx);
  const leave = { ...base, alloc: {}, warnings: [] };
  if (!strict) return { ...leave, alloc: base.alloc };
  if (!leave.items.length) throw badRequest('Vui lòng chọn ngày nghỉ (ngày có ca làm việc)');
  await assertUnlocked(leave.items);

  // trùng với đơn khác của chính người đó (so khoảng giờ: ca tiêu chuẩn, giờ tự nhập, cả ngày)
  const shiftsById = new Map((await all('SELECT id, start_time, end_time FROM work_shifts')).map((s) => [s.id, s]));
  const others = (await leaveRequests({ userId, ctx })).filter((r) => r.id !== requestId);
  for (const it of leave.items) {
    for (const o of others) {
      const x = o.items.find((i) => i.date === it.date);
      if (!x) continue;
      const overlap = rangesOverlap(itemRange(x, shiftsById), itemRange(it, shiftsById));
      if (overlap) throw badRequest(`Ngày ${fmt(it.date)} đã có đơn nghỉ "${o.title}" (${o.status === 'approved' ? 'đã duyệt' : 'chờ duyệt'})`);
    }
  }

  const violations = [];
  if (policy?.min_advance_days != null) {
    const lead = dayDiff(today, leave.from);
    if (policy.min_advance_days >= 0 && lead < policy.min_advance_days) violations.push(`Phải tạo trước ít nhất ${policy.min_advance_days} ngày`);
    if (policy.min_advance_days < 0 && lead < policy.min_advance_days) violations.push(`Chỉ được tạo sau tối đa ${-policy.min_advance_days} ngày`);
  }
  if (policy?.max_days && leave.days > policy.max_days) violations.push(`Tối đa ${num(policy.max_days)} ngày trên một đơn (đơn này ${num(leave.days)} ngày)`);
  if (policy?.max_per_cycle && policy.group_id) {
    const cyc = cycleOf(leave.from, ctx.st.cycle_start_day);
    const n = others.filter((o) => o.group_id === policy.group_id && o.from >= cyc.start && o.from <= cyc.end).length;
    if (n + 1 > policy.max_per_cycle) violations.push(`Tối đa ${policy.max_per_cycle} đơn mỗi chu kỳ (${fmt(cyc.start)} – ${fmt(cyc.end)})`);
  }

  // phân bổ quỹ
  const rule = kindRule(data.kind);
  const funds = policy && rule.funds ? policy.funds : [];
  if (funds.length) {
    const bal = await balancesOf(userId, leave.year, { exclude: requestId, ctx });
    let left = leave.days;
    const order = ctx.st.auto_deduct ? funds : funds.slice(0, 1);
    for (const code of order) {
      const b = bal.find((x) => x.code === code);
      if (!b || left <= 0) continue;
      const take = Math.max(0, Math.min(left, round2(b.remaining - b.pending)));
      if (take > 0) { leave.alloc[code] = round2(take); left = round2(left - take); }
    }
    if (left > 0) {
      const avail = bal.filter((b) => order.includes(b.code)).reduce((n, b) => n + Math.max(0, b.remaining - b.pending), 0);
      // "Giới hạn số ngày tạo ≤ số dư" luôn chặn (không phụ thuộc rule_mode)
      if (policy.limit_balance) throw badRequest(`Vượt số dư quỹ: còn ${num(avail)} ngày có thể đề xuất, đơn này ${num(leave.days)} ngày`);
      leave.alloc[order[0]] = round2((leave.alloc[order[0]] || 0) + left);
    }
  }

  if (violations.length && policy?.rule_mode === 'block') throw badRequest(violations.join(' · '));
  leave.warnings = violations;
  return leave;
}
