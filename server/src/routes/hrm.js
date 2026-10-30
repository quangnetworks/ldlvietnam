/** HRM+ modules: LDL HRM (hồ sơ nhân sự), LDL Checkin (chấm công), LDL Timeoff (nghỉ phép). */
import { Hono } from 'hono';
import { all, get, run, batch, getSetting, setSetting, notify, logActivity } from '../db.js';
import { requireAdmin, underSql, isSubordinate, hashPassword } from '../auth.js';
import { badRequest, notFound, forbidden, toInt, idList, jsonBody, formBody, storeFiles, removeFile, sendFile } from '../util.js';
import { publicFileLink } from '../files.js';
import { searchClause } from '../search.js';
import { audit, DEFAULT_GRANT_SQL } from '../platform.js';
import { assignStmt, fillVacancyStmts, industryOf, refreshSalesRoleStmt, salesSettings, vacateStmts, vacateUser } from './territory.js';
import { clientIp, ipMatches, validIpRule } from '../security.js';
import { timeoffSettings, leaveRequests, leaveContext, balancesOf, cycleOf, leaveFunds, leaveGroupIds, normalizePolicy, policyOf, RULE_MODES, leaveOfRequest, CANCEL_ROLES, SATURDAY_MODES } from '../leave.js';

const fold = (v) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase();

const r = new Hono();
const SALES_ORDER = ['NSM', 'RSM', 'ASM', 'SS', 'PG', 'SREP', 'SREP_KA'];

// ---------------------------------------------------------------- time (Asia/Ho_Chi_Minh, UTC+7, no DST)
const VN_OFFSET = 7 * 3600 * 1000;
const vnDate = (d = new Date()) => new Date(d.getTime() + VN_OFFSET).toISOString().slice(0, 10);
const vnMinutes = (utcStamp) => {
  const d = new Date(`${utcStamp.replace(' ', 'T')}Z`);
  const v = new Date(d.getTime() + VN_OFFSET);
  return v.getUTCHours() * 60 + v.getUTCMinutes();
};
const utcStamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const hm = (s) => { const [h, m] = String(s).split(':').map(Number); return h * 60 + (m || 0); };

async function jsonSetting(key, defaults) {
  try { return { ...defaults, ...JSON.parse((await getSetting(key)) || '{}') }; } catch { return { ...defaults }; }
}
const hrmSettings = () => jsonSetting('hrm_settings', { managers: [] });

/**
 * Thử việc theo Bộ luật Lao động 2019 — Điều 24 (chỉ thử việc 1 lần cho một công việc), Điều 25 (thời gian tối đa):
 * người quản lý doanh nghiệp ≤ 180 ngày; cao đẳng trở lên ≤ 60 ngày; trung cấp / công nhân kỹ thuật / nhân viên nghiệp vụ ≤ 30 ngày;
 * công việc khác ≤ 6 ngày làm việc. Công ty có thể đặt thời gian chuẩn ngắn hơn (Cài đặt HRM); gia hạn được duyệt nhưng
 * tổng thời gian không vượt mức tối đa của luật.
 */
export const PROBATION_LEVELS = {
  manager: { label: 'Người quản lý doanh nghiệp', max: 180 },
  college: { label: 'Chức danh cần trình độ cao đẳng trở lên', max: 60 },
  intermediate: { label: 'Trung cấp, công nhân kỹ thuật, nhân viên nghiệp vụ', max: 30 },
  other: { label: 'Công việc khác', max: 6, workdays: true },
};
const PROBATION_DEFAULTS = { default_level: 'college', days: { manager: 180, college: 60, intermediate: 30, other: 6 }, by_position: {} };
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
/** Quy định thử việc của công ty (danh mục HRM) + thông tin dùng để đếm ngày làm việc. */
async function probationContext() {
  const cat = await catalog();
  const pol = { ...PROBATION_DEFAULTS, ...(cat.probation || {}) };
  pol.days = { ...PROBATION_DEFAULTS.days, ...(pol.days || {}) };
  const ck = await checkinSettings();
  return { pol, holidays: new Set((cat.holidays || []).map((h) => h.date)), workSaturday: ck.work_saturday !== false };
}
/** Nhóm công việc: chọn trên hồ sơ → theo vị trí công việc (Cài đặt) → mặc định. */
function probationLevelOf(ctx, level, position) {
  if (PROBATION_LEVELS[level]) return level;
  const byPos = ctx.pol.by_position?.[position];
  return PROBATION_LEVELS[byPos] ? byPos : PROBATION_LEVELS[ctx.pol.default_level] ? ctx.pol.default_level : 'college';
}
/** Ngày cuối cùng sau n ngày (lịch) hoặc n ngày làm việc (bỏ Chủ nhật, ngày lễ, Thứ 7 nếu công ty nghỉ Thứ 7), tính cả ngày bắt đầu. */
function probationEndOf(ctx, start, level, n) {
  if (!PROBATION_LEVELS[level].workdays) return addDays(start, n - 1);
  let d = start; let count = 0;
  for (let i = 0; i < 60; i++, d = addDays(d, 1)) {
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (dow === 0 || (dow === 6 && !ctx.workSaturday) || ctx.holidays.has(d)) continue;
    if (++count >= n) return d;
  }
  return d;
}
/** Thông tin thử việc của một hồ sơ: nhóm, thời gian chuẩn của công ty, hạn tối đa theo luật. */
function probationInfo(ctx, { hire_date, probation_level, job_position, probation_end }) {
  const level = probationLevelOf(ctx, probation_level, job_position);
  const L = PROBATION_LEVELS[level];
  const std = Math.min(Math.max(1, toInt(ctx.pol.days[level], L.max)), L.max);
  return {
    level, label: L.label, legal_days: L.max, workdays: !!L.workdays, standard_days: std,
    standard_end: hire_date ? probationEndOf(ctx, hire_date, level, std) : null,
    legal_end: hire_date ? probationEndOf(ctx, hire_date, level, L.max) : null,
    end: probation_end || null,
  };
}
/** Kiểm tra ngày hết thử việc không vượt hạn tối đa theo luật. */
function checkProbationEnd(info) {
  if (info.end && info.legal_end && info.end > info.legal_end) {
    throw badRequest(`Thử việc tối đa ${info.legal_days} ${info.workdays ? 'ngày làm việc' : 'ngày'} với nhóm "${info.label}" (Điều 25 Bộ luật Lao động 2019) — hết thử việc chậm nhất ngày ${info.legal_end.split('-').reverse().join('/')}`);
  }
  if (info.end && info.end < '1900-01-01') throw badRequest('Ngày hết thử việc không hợp lệ');
}
// photo_rules: [{ office, staff, sales }] — bắt buộc chụp ảnh + định vị khi chấm công bằng điện thoại, theo văn phòng
// (office '' = nhân viên chưa gán văn phòng); staff / sales: áp dụng cho nhân viên văn phòng / đội sales (users.sales_role).
const checkinSettings = () => jsonSetting('checkin_settings', { start: '08:30', end: '17:30', grace: 10, ip_only: false, ip_rules: [], work_saturday: true, photo_rules: [] });

async function isHrManager(user) {
  if (user.role === 'admin') return true;
  return (await hrmSettings()).managers.includes(user.id);
}
async function requireHr(c) {
  if (!(await isHrManager(c.get('user')))) throw forbidden('Chỉ quản lý nhân sự mới xem được thông tin này');
}
/** Admin / HR manager see everyone; a line manager sees direct reports; everyone sees themselves. */
async function canSeeUser(viewer, userId) {
  if (viewer.id === userId || (await isHrManager(viewer))) return true;
  return isSubordinate(viewer.id, userId);
}
/** Toàn bộ đơn nghỉ và lịch nghỉ công ty: chỉ quản trị HRM (admin, quản lý nhân sự) hoặc chủ doanh nghiệp. */
async function seesAllLeave(user) {
  return !!user.is_owner || isHrManager(user);
}

// ================================================================ HRM
const HR_FIELDS = ['employee_code', 'gender', 'id_number', 'id_issue_date', 'id_issue_place', 'hire_date', 'probation_end', 'contract_type',
  'contract_end', 'work_status', 'insurance_number', 'tax_code', 'bank_account', 'emergency_contact', 'note',
  'official_date', 'office', 'job_position', 'employee_type', 'resign_date', 'resign_reason', 'engagement', 'probation_level'];
const DATE_FIELDS = ['id_issue_date', 'hire_date', 'probation_end', 'contract_end', 'official_date', 'resign_date'];
const WORK_STATUS = ['working', 'probation', 'leave', 'resigned'];
/** Hình thức hợp tác: nhân viên (hợp đồng lao động) | cộng tác viên (thỏa thuận hợp tác, hưởng % theo thỏa thuận). */
export const ENGAGEMENTS = { employee: 'Nhân viên', collaborator: 'Cộng tác viên' };
const engagementOf = (v) => {
  const t = String(v || '').trim().toLowerCase();
  if (!t) return null;
  if (ENGAGEMENTS[t]) return t;
  return /cộng tác|cong tac|^ctv$|collab/.test(t) ? 'collaborator' : /nhân viên|nhan vien|lao động|employee/.test(t) ? 'employee' : false;
};
/** Thỏa thuận hợp tác đang hiệu lực mới nhất của cộng tác viên (tỷ lệ hưởng hiển thị trên danh sách / hồ sơ). */
const AGREEMENT_SQL = (col) => `(SELECT a.${col} FROM hr_contracts a WHERE a.user_id = u.id AND a.kind = 'collab' AND a.status = 'active'
      AND (a.end_date IS NULL OR a.end_date >= date('now')) ORDER BY a.start_date DESC, a.id DESC LIMIT 1)`;

const EMP_SELECT = `SELECT u.id, u.name, u.username, u.email, u.phone, u.title, u.color, u.birthday, u.address, u.department_id, u.manager_id,
    u.active, u.sales_role, u.sales_industry, d.name AS department_name, m.name AS manager_name, h.*,
    (SELECT c.to_value || ' (' || c.effective_date || ')' FROM hr_careers c WHERE c.user_id = u.id AND c.type = 'promotion'
      ORDER BY c.effective_date DESC, c.id DESC LIMIT 1) AS last_promotion,
    COALESCE((SELECT GROUP_CONCAT(t.name || IFNULL(' · ' || tm.industry, '') || CASE WHEN tm.is_concurrent
      THEN ' (KN' || IFNULL(' ' || tm.role || ' -' || tm.sub_index, '') || IFNULL(' đến ' || tm.until, '') || ')' ELSE '' END, ', ') FROM territory_members tm
      JOIN territories t ON t.id = tm.territory_id WHERE tm.user_id = u.id),
      (SELECT 'Đã rời: ' || GROUP_CONCAT(t.name || IFNULL(' · ' || th.industry, ''), ', ') FROM territory_history th
        JOIN territories t ON t.id = th.territory_id WHERE th.user_id = u.id AND IFNULL(h.work_status, 'working') = 'resigned')) AS territory_names,
    ${AGREEMENT_SQL('commission_rate')} AS commission_rate, ${AGREEMENT_SQL('commission_basis')} AS commission_basis,
    (SELECT t.name FROM territories t WHERE t.id = ${AGREEMENT_SQL('territory_id')}) AS collab_territory
  FROM users u LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN users m ON m.id = u.manager_id
  LEFT JOIN hr_profiles h ON h.user_id = u.id`;
const empView = (e) => {
  const v = { ...e, id: e.id ?? e.user_id, work_status: e.work_status || 'working', engagement: e.engagement || 'employee' };
  v.payroll_missing = payrollMissing(v);
  return v;
};

r.get('/hrm/meta', async (c) => c.json({ is_manager: await isHrManager(c.get('user')), settings: await hrmSettings() }));

r.get('/hrm/employees', async (c) => {
  await requireHr(c);
  const q = c.req.query();
  const { where, params } = employeeFilter(c.get('user'), q, q.q ? await searchClause('user', q.q, 'u.id') : null);
  if (toInt(q.department_id)) { where.push('u.department_id = ?'); params.push(toInt(q.department_id)); }
  if (q.contract === 'expiring') { where.push("h.contract_end IS NOT NULL AND h.contract_end BETWEEN date('now') AND date('now', '+30 day')"); }
  const rows = await all(`${EMP_SELECT} WHERE ${where.join(' AND ')} ORDER BY u.name COLLATE NOCASE`, ...params);
  return c.json(rows.map(empView));
});

/**
 * Bộ lọc danh sách nhân sự theo view (giống Base HRM): đang làm việc (mặc định), tất cả, tôi quản lý, thử việc, tạm nghỉ, nghỉ việc.
 * Tham số cũ status=… vẫn dùng được.
 */
/** `search`: searchClause('user', …) khi có từ khoá — tên, tài khoản, mã nhân viên, email, điện thoại, văn phòng, vị trí. */
function employeeFilter(user, q, search = null) {
  const where = ["u.role <> 'guest'"];
  const params = [];
  const view = q.view || q.status || 'working_all';
  if (view === 'all') { /* mọi nhân sự */ } else if (view === 'resigned') where.push("(h.work_status = 'resigned' OR u.active = 0)");
  else if (view === 'mine') { where.push(`${underSql('u.id')} AND u.active = 1 AND IFNULL(h.work_status, 'working') <> 'resigned'`); params.push(user.id); }
  else if (view === 'payroll') where.push(`u.active = 1 AND IFNULL(h.work_status, 'working') <> 'resigned' AND ${PAYROLL_MISSING_SQL}`);
  else if (view === 'collaborator') where.push("u.active = 1 AND IFNULL(h.work_status, 'working') <> 'resigned' AND h.engagement = 'collaborator'");
  else if (['working', 'probation', 'leave'].includes(view)) { where.push("IFNULL(h.work_status, 'working') = ? AND u.active = 1"); params.push(view); }
  else where.push("u.active = 1 AND IFNULL(h.work_status, 'working') <> 'resigned'");
  if (toInt(q.department_id)) { where.push('u.department_id = ?'); params.push(toInt(q.department_id)); }
  for (const k of ['office', 'employee_type', 'job_position', 'gender']) if (q[k]) { where.push(`h.${k} = ?`); params.push(q[k]); }
  if (q.engagement === 'collaborator') where.push("h.engagement = 'collaborator'");
  else if (q.engagement === 'employee') where.push("IFNULL(h.engagement, 'employee') = 'employee'");
  if (q.sales_role === 'none') where.push('u.sales_role IS NULL');
  else if (q.sales_role) { where.push('u.sales_role = ?'); params.push(q.sales_role); }
  // địa bàn: người phụ trách địa bàn đó và mọi địa bàn con (VD chọn "Miền Bắc" → RSM, ASM, SS, SREP… của miền)
  // người đã nghỉ việc: tính theo vị trí đã từng phụ trách (lịch sử)
  if (toInt(q.territory_id)) {
    const sub = `(WITH RECURSIVE sub(id) AS (SELECT ? UNION ALL SELECT x.id FROM territories x JOIN sub ON x.parent_id = sub.id) SELECT id FROM sub)`;
    where.push(`(u.id IN (SELECT tm.user_id FROM territory_members tm WHERE tm.territory_id IN ${sub})
      OR (IFNULL(h.work_status, 'working') = 'resigned' AND u.id IN (SELECT th.user_id FROM territory_history th WHERE th.territory_id IN ${sub}))
      OR u.id IN (SELECT a.user_id FROM hr_contracts a WHERE a.kind = 'collab' AND a.status = 'active' AND a.territory_id IN ${sub}))`);
    params.push(toInt(q.territory_id), toInt(q.territory_id), toInt(q.territory_id));
  }
  // ngành hàng: người phụ trách ngành đó (tính cả người phụ trách chung khi chọn kèm địa bàn / vị trí thì vẫn lọc đúng ngành)
  if (q.industry) { where.push('(u.id IN (SELECT user_id FROM territory_members WHERE industry = ?) OR u.sales_industry = ?)'); params.push(String(q.industry), String(q.industry)); }
  if (search) where.push(search.sql);
  if (q.contract === 'expiring') { where.push("h.contract_end IS NOT NULL AND h.contract_end BETWEEN date('now') AND date('now', '+30 day')"); }
  return { where, params };
}

const csvCell = (v) => { const t = v == null ? '' : String(v); return /[",\n;]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
const EXPORT_COLS = [
  ['employee_code', 'Mã NV'], ['name', 'Họ tên'], ['username', 'Tài khoản'], ['work_status', 'Trạng thái'], ['title', 'Chức danh'],
  ['department_name', 'Phòng ban'], ['manager_name', 'Quản lý trực tiếp'], ['sales_role', 'Vị trí kinh doanh'], ['sales_industry', 'Ngành hàng'], ['territory_names', 'Địa bàn phụ trách'], ['job_position', 'Vị trí công việc'], ['engagement', 'Hình thức hợp tác'], ['commission_rate', 'Tỷ lệ hưởng (%)'], ['collab_territory', 'Khu vực cộng tác'], ['employee_type', 'Phân loại nhân sự'],
  ['office', 'Văn phòng'], ['gender', 'Giới tính'], ['birthday', 'Ngày sinh'], ['phone', 'Điện thoại'], ['email', 'Email'],
  ['hire_date', 'Ngày bắt đầu'], ['official_date', 'Ngày chính thức'], ['contract_type', 'Hợp đồng'], ['contract_end', 'Hết hạn HĐ'],
  ['id_number', 'Số CCCD'], ['insurance_number', 'Số sổ BHXH'], ['tax_code', 'MST TNCN'], ['bank_account', 'Tài khoản ngân hàng'],
  ['last_promotion', 'Thăng tiến gần nhất'], ['resign_date', 'Ngày nghỉ việc'], ['resign_reason', 'Lý do nghỉ việc'],
];
const STATUS_TEXT = { working: 'Chính thức', probation: 'Thử việc', leave: 'Tạm nghỉ', resigned: 'Đã nghỉ việc' };
/** Thông tin bắt buộc để nhận lương / thù lao (sổ BHXH chỉ áp dụng nhân viên có hợp đồng lao động). */
export const PAYROLL_FIELDS = { id_number: 'Số CCCD', tax_code: 'Mã số thuế TNCN', bank_account: 'Tài khoản ngân hàng', insurance_number: 'Số sổ BHXH' };
const PAYROLL_MISSING_SQL = `(IFNULL(h.id_number, '') = '' OR IFNULL(h.tax_code, '') = '' OR IFNULL(h.bank_account, '') = ''
  OR (IFNULL(h.engagement, 'employee') = 'employee' AND IFNULL(h.insurance_number, '') = ''))`;
const payrollMissing = (e) => Object.keys(PAYROLL_FIELDS).filter((k) => !String(e[k] ?? '').trim() && !(k === 'insurance_number' && e.engagement === 'collaborator'));

/** Trích xuất danh sách nhân sự (CSV mở bằng Excel), theo view & bộ lọc đang chọn. */
r.get('/hrm/employees/export', async (c) => {
  await requireHr(c);
  const eq = c.req.query();
  const { where, params } = employeeFilter(c.get('user'), eq, eq.q ? await searchClause('user', eq.q, 'u.id') : null);
  const rows = (await all(`${EMP_SELECT} WHERE ${where.join(' AND ')} ORDER BY u.name COLLATE NOCASE`, ...params)).map(empView);
  const lines = [EXPORT_COLS.map(([, l]) => l).join(','),
    ...rows.map((e) => EXPORT_COLS.map(([k]) => csvCell(k === 'work_status' ? STATUS_TEXT[e.work_status] : k === 'engagement' ? ENGAGEMENTS[e.engagement] : e[k])).join(','))];
  await audit(c.get('user').id, 'hrm.export', `Trích xuất ${rows.length} hồ sơ nhân sự`);
  return new Response(`\uFEFF${lines.join('\r\n')}`, { headers: {
    'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="nhan-su-${vnDate()}.csv"` } });
});

/**
 * Nhập hồ sơ nhân sự từ Excel (client đọc tệp, gửi các dòng theo từng sheet):
 *  - rows (sheet "Nhân sự"): xác định bằng tài khoản hoặc mã NV; chưa có thì **tạo tài khoản mới** (mật khẩu mặc định,
 *    thiếu tài khoản thì dùng mã NV); cập nhật thông tin tài khoản, hồ sơ HRM, quản lý trực tiếp, vị trí kinh doanh – địa bàn – ngành hàng
 *  - careers (sheet "Lịch sử công tác"): thăng tiến, điều chỉnh lương, điều chuyển, khen thưởng, kỷ luật (bỏ qua dòng trùng)
 *  - contracts (sheet "Hợp đồng"): các hợp đồng lao động đã ký (bỏ qua dòng trùng)
 * Chỉ các ô có giá trị được cập nhật. Lịch sử nhập vào chỉ ghi nhận, không đổi chức danh / phòng ban hiện tại.
 */
r.post('/hrm/employees/import', async (c) => {
  await requireHr(c);
  return c.json(await importProfiles(c, await jsonBody(c)));
});

const STATUS_BY_TEXT = Object.fromEntries(Object.entries(STATUS_TEXT).map(([k, v]) => [v.toLowerCase(), k]));
const clean = (v) => (v === undefined || v === null ? '' : String(v).trim());
/** dd/mm/yyyy | yyyy-mm-dd → yyyy-mm-dd; '' → null; sai định dạng → false */
function isoDate(v) {
  const t = clean(v);
  if (!t) return null;
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t);
  const d = m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : t.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) ? d : false;
}
const AVATAR_COLORS = ['#2d7ff9', '#20c997', '#f59f00', '#e8590c', '#7048e8', '#d6336c', '#0ca678', '#1098ad', '#ae3ec9', '#5c940d'];
const SALES_ROLE_BY_TEXT = { nsm: 'NSM', rsm: 'RSM', asm: 'ASM', ss: 'SS', pg: 'PG', srep: 'SREP', 'srep ka': 'SREP_KA', srep_ka: 'SREP_KA', srepka: 'SREP_KA' };

/**
 * Quy mô lớn (hàng trăm nhân sự / lần): đọc trước mọi dữ liệu cần tra cứu, kiểm tra từng dòng trong bộ nhớ,
 * rồi ghi theo lô — số truy vấn không tăng theo số dòng (Cloudflare D1 giới hạn số truy vấn mỗi lần gọi API).
 * id tài khoản / phòng ban mới được cấp trước để các câu lệnh sau (hồ sơ, quản lý, phân công) tham chiếu được.
 */
async function importProfiles(c, body) {
  const actor = c.get('user');
  const rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 1000);
  const careerRows = (Array.isArray(body.careers) ? body.careers : []).slice(0, 5000);
  const contractRows = (Array.isArray(body.contracts) ? body.contracts : []).slice(0, 3000);
  const createAccounts = !!body.create_accounts;
  const res = { created: 0, updated: 0, assignments: 0, careers: 0, contracts: 0, skipped: 0, errors: [], new_accounts: [] };
  const err = (sheet, i, msg) => res.errors.push(`${sheet} – dòng ${i + 2}: ${msg}`);

  const users = await all('SELECT u.id, u.username, u.role, u.is_owner, h.employee_code FROM users u LEFT JOIN hr_profiles h ON h.user_id = u.id');
  const byUser = new Map(users.map((u) => [u.username.toLowerCase(), u]));
  const byCode = new Map(users.filter((u) => u.employee_code).map((u) => [u.employee_code.toLowerCase(), u]));
  const find = (row) => byUser.get(clean(row.username).replace(/^@/, '').toLowerCase()) || byCode.get(clean(row.employee_code).toLowerCase());
  const newUsername = (row) => (clean(row.username).replace(/^@/, '') || clean(row.employee_code)).toLowerCase();

  // tài khoản mới cần mật khẩu mặc định — kiểm tra trước khi ghi bất cứ dòng nào
  const needNew = createAccounts && rows.some((row) => !find(row) && newUsername(row));
  let hash = null;
  if (needNew) {
    if (String(body.password || '').length < 6) throw badRequest('Nhập mật khẩu mặc định (ít nhất 6 ký tự) cho các tài khoản mới');
    hash = await hashPassword(String(body.password));
  }
  const [deps, territories, industries, adminTitles, maxIds] = await Promise.all([
    all('SELECT id, name FROM departments'), all('SELECT id, name, level FROM territories'), salesSettings().then((x) => x.industries),
    getSetting('wework_settings').then((v) => { try { return JSON.parse(v || '{}').admin_titles || ['Quản trị']; } catch { return ['Quản trị']; } }),
    get('SELECT (SELECT IFNULL(MAX(id), 0) FROM users) AS u, (SELECT IFNULL(MAX(id), 0) FROM departments) AS d'),
  ]);
  let nextUser = maxIds.u; let nextDep = maxIds.d;
  const S = [];                      // câu lệnh ghi, chạy theo thứ tự
  const depId = (name) => {
    if (!name) return null;
    let d = deps.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!d) { d = { id: ++nextDep, name }; deps.push(d); S.push(['INSERT INTO departments(id, name) VALUES (?,?)', [d.id, name.slice(0, 120)]]); }
    return d.id;
  };
  const nt = (x) => String(x || '').normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
  const isAdminTitle = (t) => !!nt(t) && adminTitles.some((x) => nt(x) && (nt(t) === nt(x) || nt(t).startsWith(`${nt(x)} `)));
  const salesTouched = new Set();
  const managerLinks = [];

  for (const [i, row] of rows.entries()) {
    const SH = 'Nhân sự';
    let u = find(row);
    const name = clean(row.name);
    let title = clean(row.title);
    if (title && actor.role !== 'admin' && isAdminTitle(title)) { err(SH, i, `chức danh "${title}" có quyền quản trị — chỉ quản trị viên được đặt`); title = ''; }
    const birthday = isoDate(row.birthday);
    if (birthday === false) err(SH, i, `ngày sinh "${row.birthday}" không hợp lệ`);
    let changed = false;
    if (!u) {
      const username = newUsername(row);
      if (!username) { err(SH, i, 'thiếu Tài khoản / Mã NV'); continue; }
      if (!createAccounts) { err(SH, i, `không tìm thấy nhân sự ${username} (bật "Tạo tài khoản mới" để thêm)`); continue; }
      if (!/^[\w.@-]{2,64}$/.test(username)) { err(SH, i, `tài khoản "${username}" chỉ gồm chữ không dấu, số, . _ - @`); continue; }
      if (!name) { err(SH, i, `tài khoản mới ${username} cần Họ tên`); continue; }
      const resigned = /nghỉ việc|resigned/i.test(clean(row.work_status));
      u = { id: ++nextUser, username, role: 'member' };
      S.push([`INSERT INTO users(id, username, password_hash, name, email, phone, title, department_id, role, birthday, active, color)
        VALUES (?,?,?,?,?,?,?,?, 'member', ?, ?, ?)`, [u.id, username, hash, name.slice(0, 120), clean(row.email) || null, clean(row.phone) || null,
        title.slice(0, 120) || null, depId(clean(row.department)), birthday || null, resigned ? 0 : 1, AVATAR_COLORS[u.id % AVATAR_COLORS.length]]]);
      S.push([DEFAULT_GRANT_SQL, [u.id]]);
      byUser.set(username, u);
      res.created++;
      res.new_accounts.push(username);
    } else if (name || title || row.email || row.phone || birthday || row.department) {
      if ((u.role === 'admin' || u.is_owner) && actor.role !== 'admin') err(SH, i, `@${u.username} là quản trị viên — chỉ cập nhật hồ sơ HRM, không đổi thông tin tài khoản`);
      else {
        S.push([`UPDATE users SET name = COALESCE(NULLIF(?, ''), name), email = COALESCE(NULLIF(?, ''), email), phone = COALESCE(NULLIF(?, ''), phone),
          title = COALESCE(NULLIF(?, ''), title), birthday = COALESCE(?, birthday), department_id = COALESCE(?, department_id) WHERE id = ?`,
        [name.slice(0, 120), clean(row.email), clean(row.phone), title.slice(0, 120), birthday || null, depId(clean(row.department)), u.id]]);
        changed = true;
      }
    }
    if (clean(row.employee_code)) byCode.set(clean(row.employee_code).toLowerCase(), u);
    // hồ sơ HRM
    const set = {};
    for (const k of HR_FIELDS) {
      let v = clean(row[k]);
      if (!v) continue;
      if (DATE_FIELDS.includes(k)) { const d = isoDate(v); if (!d) { err(SH, i, `ngày "${v}" không hợp lệ`); continue; } v = d; }
      if (k === 'work_status') v = WORK_STATUS.includes(v) ? v : STATUS_BY_TEXT[v.toLowerCase()] || null;
      if (k === 'engagement') { v = engagementOf(v); if (v === false) { err(SH, i, `hình thức hợp tác "${row[k]}" không hợp lệ (Nhân viên / Cộng tác viên)`); continue; } }
      if (v) set[k] = v.slice(0, 500);
    }
    if (Object.keys(set).length) {
      const keys = Object.keys(set);
      S.push([`INSERT INTO hr_profiles(user_id, ${keys.join(', ')}, updated_at) VALUES (?, ${keys.map(() => '?').join(', ')}, datetime('now'))
        ON CONFLICT(user_id) DO UPDATE SET ${keys.map((k) => `${k} = excluded.${k}`).join(', ')}, updated_at = datetime('now')`, [u.id, ...keys.map((k) => set[k])]]);
      changed = true;
    }
    if (clean(row.manager_username)) managerLinks.push([i, u, clean(row.manager_username).replace(/^@/, '')]);
    // nghỉ việc: rời mọi vị trí đang giữ trong cơ cấu (các vị trí đó để trống chờ người mới)
    const resigned = set.work_status === 'resigned';
    if (resigned) S.push(...vacateStmts(u.id));
    // nghỉ việc: vô hiệu hoá tài khoản Account (trừ Chủ doanh nghiệp, chính mình, quản trị viên khi người nhập không phải quản trị viên)
    if (resigned && !u.is_owner && u.id !== actor.id && !(u.role === 'admin' && actor.role !== 'admin') && !res.new_accounts.includes(u.username)) {
      S.push(['UPDATE users SET active = 0 WHERE id = ? AND active = 1', [u.id]]);
      res.deactivated = (res.deactivated || 0) + 1;
    }
    // vị trí kinh doanh – địa bàn – ngành hàng (phân công chính)
    if (clean(row.sales_role)) {
      const role = SALES_ROLE_BY_TEXT[clean(row.sales_role).toLowerCase().replace(/\s+/g, ' ')];
      const tname = clean(row.territory).toLowerCase();
      const cands = territories.filter((t) => t.name.toLowerCase() === tname);
      const lv = { NSM: ['national'], RSM: ['region'], ASM: ['area'] }[role] || ['province', 'area'];
      const t = cands.sort((a, b) => lv.indexOf(a.level) - lv.indexOf(b.level)).find((x) => lv.includes(x.level)) || cands[0];
      if (!role) err(SH, i, `vị trí kinh doanh "${row.sales_role}" không hợp lệ (NSM, RSM, ASM, SS, PG, SREP, SREP KA)`);
      else if (!tname) {
        // chưa rõ địa bàn: chỉ ghi vị trí / ngành hàng lên hồ sơ, phân công trên sơ đồ sau
        try {
          S.push(['UPDATE users SET sales_role = ?, sales_industry = ? WHERE id = ?', [role, industryOf(industries, row.industry), u.id]]);
          res.no_territory = (res.no_territory || 0) + 1;
        } catch (e) { err(SH, i, e.message); }
      } else if (!t) err(SH, i, `không tìm thấy địa bàn "${row.territory || ''}" trong Cơ cấu kinh doanh`);
      else {
        try {
          const industry = industryOf(industries, row.industry);
          if (resigned) {
            // nhân sự đã nghỉ: chỉ lưu là vị trí ĐÃ TỪNG phụ trách (không chiếm chỗ, không tạo vị trí trống)
            assignStmt(t, u.id, role, { industry });   // kiểm tra vị trí khớp cấp địa bàn
            const since = isoDate(row.hire_date) || null; const ended = set.resign_date || isoDate(row.resign_date) || vnDate();
            S.push([`INSERT INTO territory_history(territory_id, user_id, role, industry, since, ended_at, reason, closed)
              SELECT ?,?,?,?,?,?, 'resigned', 1 WHERE NOT EXISTS (SELECT 1 FROM territory_history WHERE territory_id = ? AND user_id = ? AND role = ?
                AND IFNULL(since, '') = IFNULL(?, '') AND ended_at = ?)`, [t.id, u.id, role, industry, since, ended, t.id, u.id, role, since, ended]]);
            S.push(['UPDATE users SET sales_role = ?, sales_industry = ? WHERE id = ?', [role, industry, u.id]]);
            res.past_posts = (res.past_posts || 0) + 1;
          } else {
            S.push(assignStmt(t, u.id, role, { industry, since: isoDate(row.hire_date) || null }), ...fillVacancyStmts(t, u.id, role, { industry }));
            salesTouched.add(u.id);
            res.assignments++;
          }
        } catch (e) { err(SH, i, e.message); }
      }
    }
    if (changed && !res.new_accounts.includes(u.username)) res.updated++;
  }
  for (const [i, u, m] of managerLinks) {
    const mgr = byUser.get(m.toLowerCase()) || byCode.get(m.toLowerCase());
    if (!mgr || mgr.id === u.id) { err('Nhân sự', i, `không tìm thấy quản lý "${m}"`); continue; }
    S.push(['UPDATE users SET manager_id = ? WHERE id = ?', [mgr.id, u.id]]);
  }
  for (const id of salesTouched) S.push(refreshSalesRoleStmt(id));

  // lịch sử công tác & hợp đồng: đọc sẵn bản ghi đã có của những người trong tệp để bỏ qua dòng trùng
  const known = JSON.stringify(users.map((x) => x.id));
  const [oldCareers, oldContracts] = await Promise.all([
    careerRows.length ? all("SELECT user_id, type, effective_date, IFNULL(to_value, '') AS v FROM hr_careers WHERE user_id IN (SELECT value FROM json_each(?))", known) : [],
    contractRows.length ? all('SELECT user_id, code, contract_type, start_date FROM hr_contracts WHERE user_id IN (SELECT value FROM json_each(?))', known) : [],
  ]);
  const careerKeys = new Set(oldCareers.map((x) => `${x.user_id}|${x.type}|${x.effective_date}|${x.v}`));
  const contractKeys = new Set(oldContracts.flatMap((x) => [x.code ? `${x.user_id}|#${x.code}` : null, `${x.user_id}|${x.contract_type}|${x.start_date}`].filter(Boolean)));
  const careerType = Object.fromEntries([...Object.entries(CAREER_TYPES).map(([k, v]) => [v.toLowerCase(), k]), ...Object.keys(CAREER_TYPES).map((k) => [k, k]),
    ['bổ nhiệm', 'promotion'], ['tăng lương', 'raise'], ['luân chuyển', 'transfer']]);
  for (const [i, row] of careerRows.entries()) {
    const SH = 'Lịch sử công tác';
    const u = find(row);
    if (!u) { err(SH, i, `không tìm thấy nhân sự ${row.username || row.employee_code || ''}`); continue; }
    const type = careerType[clean(row.type).toLowerCase()];
    const date = isoDate(row.effective_date);
    if (!type) { err(SH, i, `loại "${row.type || ''}" không hợp lệ (Thăng tiến, Điều chỉnh lương, Điều chuyển, Khen thưởng, Kỷ luật)`); continue; }
    if (!date) { err(SH, i, 'ngày hiệu lực không hợp lệ'); continue; }
    const to = clean(row.to_value).slice(0, 300) || null;
    const key = `${u.id}|${type}|${date}|${to || ''}`;
    if (careerKeys.has(key)) { res.skipped++; continue; }
    careerKeys.add(key);
    S.push(['INSERT INTO hr_careers(user_id, type, effective_date, from_value, to_value, decision_no, note, created_by) VALUES (?,?,?,?,?,?,?,?)',
      [u.id, type, date, clean(row.from_value).slice(0, 300) || null, to, clean(row.decision_no).slice(0, 60) || null, clean(row.note).slice(0, 2000) || null, actor.id]]);
    res.careers++;
  }
  const contractStatus = { ...Object.fromEntries(Object.entries(CONTRACT_STATUS).map(([k, v]) => [v.toLowerCase(), k])), 'hết hạn': 'ended', 'chấm dứt': 'terminated', 'hiệu lực': 'active' };
  const touched = new Set();
  for (const [i, row] of contractRows.entries()) {
    const SH = 'Hợp đồng';
    const u = find(row);
    if (!u) { err(SH, i, `không tìm thấy nhân sự ${row.username || row.employee_code || ''}`); continue; }
    let k;
    try {
      const start = isoDate(row.start_date); const end = isoDate(row.end_date);
      if (start === false || end === false) throw badRequest('ngày không hợp lệ');
      const kind = /thỏa thuận|thoả thuận|thoa thuan|cộng tác|cong tac|ctv|collab/i.test(`${clean(row.kind)} ${clean(row.contract_type)}`) || clean(row.commission_rate) ? 'collab' : 'labor';
      const cycle = Object.entries(PAYMENT_CYCLES).find(([key, l]) => [key, l.toLowerCase()].includes(clean(row.payment_cycle).toLowerCase()))?.[0] || null;
      k = parseContract({ ...row, kind, payment_cycle: cycle, start_date: start, end_date: end, status: contractStatus[clean(row.status).toLowerCase()] || clean(row.status) || 'active' });
    } catch (e) { err(SH, i, e.message); continue; }
    const key = k.code ? `${u.id}|#${k.code}` : `${u.id}|${k.contract_type}|${k.start_date}`;
    if (contractKeys.has(key)) { res.skipped++; continue; }
    contractKeys.add(key);
    S.push([`INSERT INTO hr_contracts(user_id, code, contract_type, start_date, end_date, salary, status, note, kind, commission_rate, commission_basis, payment_cycle, scope, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [u.id, k.code, k.contract_type, k.start_date, k.end_date, k.salary, k.status, k.note,
      k.kind, k.commission_rate, k.commission_basis, k.payment_cycle, k.scope, actor.id]]);
    touched.add(u.id);
    res.contracts++;
  }
  for (const id of touched) S.push(syncContractStmt(id));
  for (let i = 0; i < S.length; i += 100) await batch(S.slice(i, i + 100));
  await audit(actor.id, 'hrm.import', `Nhập hồ sơ nhân sự: ${res.created} tài khoản mới, ${res.updated} cập nhật, ${res.careers} lịch sử, ${res.contracts} hợp đồng`);
  return res;
}

/**
 * Thêm trực tiếp một nhân sự: tạo tài khoản LDL (đăng nhập được ngay, cấp các ứng dụng đang bật) + hồ sơ HRM.
 * Cộng tác viên: kèm thỏa thuận hợp tác hưởng % (thay cho hợp đồng lao động); nhân viên: có thể kèm hợp đồng lao động.
 */
r.post('/hrm/employees', async (c) => {
  await requireHr(c);
  const actor = c.get('user');
  const b = await jsonBody(c);
  const name = clean(b.name).slice(0, 120);
  const username = clean(b.username).replace(/^@/, '').toLowerCase();
  if (!name) throw badRequest('Nhập họ tên');
  if (!/^[\w.@-]{2,64}$/.test(username)) throw badRequest('Tài khoản đăng nhập 2–64 ký tự, chỉ gồm chữ không dấu, số và . _ - @');
  if (String(b.password || '').length < 6) throw badRequest('Mật khẩu ít nhất 6 ký tự');
  if (await get('SELECT 1 FROM users WHERE lower(username) = ?', username)) throw badRequest(`Tài khoản @${username} đã tồn tại`);
  const code = clean(b.employee_code).slice(0, 60);
  if (code && (await get('SELECT 1 FROM hr_profiles WHERE lower(employee_code) = lower(?)', code))) throw badRequest(`Mã nhân viên ${code} đã được dùng`);
  const engagement = b.engagement === 'collaborator' ? 'collaborator' : 'employee';
  if (b.work_status && !['working', 'probation'].includes(b.work_status)) throw badRequest('Trạng thái không hợp lệ');
  for (const k of [...DATE_FIELDS, 'birthday']) if (b[k] && isoDate(b[k]) === false) throw badRequest('Ngày không hợp lệ');
  const depId = toInt(b.department_id);
  if (depId && !(await get('SELECT 1 FROM departments WHERE id = ?', depId))) throw badRequest('Phòng ban không tồn tại');
  const mgrId = toInt(b.manager_id);
  if (mgrId && !(await get('SELECT 1 FROM users WHERE id = ?', mgrId))) throw badRequest('Quản lý không tồn tại');
  const title = clean(b.title).slice(0, 120);
  if (title && actor.role !== 'admin') {
    const adminTitles = await getSetting('wework_settings').then((v) => { try { return JSON.parse(v || '{}').admin_titles || ['Quản trị']; } catch { return ['Quản trị']; } });
    const nt = (x) => String(x || '').normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
    if (adminTitles.some((x) => nt(x) && (nt(title) === nt(x) || nt(title).startsWith(`${nt(x)} `)))) throw forbidden(`Chức danh "${title}" có quyền quản trị — chỉ quản trị viên được đặt`);
  }
  // hợp đồng / thỏa thuận đi kèm (kiểm tra trước khi ghi)
  const a = b.agreement || null;
  const k = engagement === 'collaborator' || (a && a.contract_type)
    ? parseContract({ ...(a || {}), kind: engagement === 'collaborator' ? 'collab' : 'labor', start_date: a?.start_date || isoDate(b.hire_date) || vnDate(), status: 'active' })
    : null;
  if (k) await checkTerritory(k);

  const hr = { employee_code: code || null, engagement };
  for (const f of HR_FIELDS) {
    if (f === 'employee_code' || f === 'engagement' || b[f] === undefined || b[f] === null || b[f] === '') continue;
    hr[f] = DATE_FIELDS.includes(f) ? isoDate(b[f]) : String(b[f]).trim().slice(0, 500);
  }
  hr.work_status = b.work_status || 'working';
  if (engagement === 'collaborator' && !hr.employee_type) hr.employee_type = 'Cộng tác viên';
  if (hr.work_status === 'probation') {
    hr.hire_date ||= vnDate();                         // chưa nhập: bắt đầu từ hôm nay
    const info = probationInfo(await probationContext(), hr);
    hr.probation_level = info.level;
    hr.probation_end ||= info.standard_end;            // tự động theo quy định
    checkProbationEnd({ ...info, end: hr.probation_end });
  }
  const keys = Object.keys(hr);
  const { lastId: id } = await run(`INSERT INTO users(username, password_hash, name, email, phone, title, department_id, manager_id, role, birthday, address, active, color)
    VALUES (?,?,?,?,?,?,?,?, 'member', ?, ?, 1, ?)`, username, await hashPassword(String(b.password)), name, clean(b.email) || null, clean(b.phone) || null,
  title || null, depId || null, mgrId || null, isoDate(b.birthday) || null, clean(b.address).slice(0, 300) || null,
  AVATAR_COLORS[[...username].reduce((s, ch) => s + ch.charCodeAt(0), 0) % AVATAR_COLORS.length]);
  await batch([
    [DEFAULT_GRANT_SQL, [id]],
    [`INSERT INTO hr_profiles(user_id, ${keys.join(', ')}, updated_at) VALUES (?, ${keys.map(() => '?').join(', ')}, datetime('now'))`, [id, ...keys.map((x) => hr[x])]],
  ]);
  if (k) {
    await insertContract(id, k, null, actor.id, false);
    await syncProfileContract(id);
  }
  await audit(actor.id, 'hrm.create', `Thêm ${engagement === 'collaborator' ? `cộng tác viên (${k.commission_rate}%)` : 'nhân sự'} ${name} (@${username})`);
  return c.json(empView(await get(`${EMP_SELECT} WHERE u.id = ?`, id)), 201);
});

/**
 * Chuyển sang cộng tác viên cho một khu vực công ty quy định — cho cả nhân viên đang làm (thử việc / chính thức / tạm nghỉ)
 * và nhân sự đã nghỉ việc quay lại:
 * mở lại tài khoản, hồ sơ chuyển sang "Cộng tác viên – đang làm việc", thêm thỏa thuận hợp tác hưởng % (kèm khu vực),
 * ghi "Quay lại làm việc" vào lịch sử công tác. Hồ sơ, hợp đồng, lịch sử cũ được giữ nguyên.
 */
r.post('/hrm/employees/:id/rejoin', async (c) => {
  await requireHr(c);
  const actor = c.get('user');
  const id = toInt(c.req.param('id'));
  const u = await get(`SELECT u.id, u.name, u.username, u.role, u.active, h.work_status, h.hire_date, h.resign_date, h.engagement
    FROM users u LEFT JOIN hr_profiles h ON h.user_id = u.id WHERE u.id = ?`, id);
  if (!u) throw notFound('Nhân sự không tồn tại');
  const returning = u.work_status === 'resigned' || !u.active;
  if (!returning && u.engagement === 'collaborator') throw badRequest(`${u.name} đang là cộng tác viên — thêm / sửa thỏa thuận ở tab Thỏa thuận hợp tác`);
  if (u.role === 'admin' && actor.role !== 'admin') throw forbidden('Chỉ quản trị viên mới mở lại tài khoản quản trị');
  const b = await jsonBody(c);
  const start = isoDate(b.start_date) || vnDate();
  const k = parseContract({ ...b, kind: 'collab', start_date: start, status: 'active' });
  if (!k.territory_id) throw badRequest('Chọn khu vực cộng tác do công ty quy định');
  await checkTerritory(k);
  const mgrId = b.manager_id === undefined ? undefined : toInt(b.manager_id) || null;
  if (mgrId && (mgrId === id || !(await get('SELECT 1 FROM users WHERE id = ?', mgrId)))) throw badRequest('Người phụ trách không hợp lệ');
  const territory = (await get('SELECT name FROM territories WHERE id = ?', k.territory_id)).name;
  const before = [u.hire_date && `từ ${u.hire_date}`, u.resign_date && `nghỉ việc ${u.resign_date}`].filter(Boolean).join(', ');
  const was = returning ? 'Nhân sự cũ' : `Nhân viên – ${STATUS_TEXT[u.work_status || 'working'] || 'Chính thức'}`;
  await batch([
    ['UPDATE users SET active = 1 WHERE id = ?', [id]],
    ...(mgrId !== undefined ? [['UPDATE users SET manager_id = ? WHERE id = ?', [mgrId, id]]] : []),
    ...(clean(b.title) ? [['UPDATE users SET title = ? WHERE id = ?', [clean(b.title).slice(0, 120), id]]] : []),
    [`INSERT INTO hr_profiles(user_id, work_status, engagement, employee_type, hire_date, updated_at) VALUES (?, 'working', 'collaborator', 'Cộng tác viên', ?, datetime('now'))
      ON CONFLICT(user_id) DO UPDATE SET work_status = 'working', engagement = 'collaborator', employee_type = 'Cộng tác viên', hire_date = excluded.hire_date,
        probation_end = NULL, official_date = NULL, resign_date = NULL, resign_reason = NULL, updated_at = datetime('now')`, [id, start]],
    // hợp đồng lao động / thỏa thuận cũ còn hiệu lực: kết thúc trước ngày bắt đầu hợp tác
    [`UPDATE hr_contracts SET status = 'ended', end_date = CASE WHEN end_date IS NOT NULL AND end_date < ? THEN end_date ELSE date(?, '-1 day') END,
      updated_at = datetime('now') WHERE user_id = ? AND status = 'active'`, [start, start, id]],
    ['INSERT INTO hr_careers(user_id, type, effective_date, from_value, to_value, decision_no, note, created_by) VALUES (?,?,?,?,?,?,?,?)',
      [id, returning ? 'rejoin' : 'transfer', start, before ? `${was} (${before})` : was, `Cộng tác viên – ${territory} (${k.commission_rate}%)`, k.code, clean(b.note).slice(0, 2000) || null, actor.id]],
  ]);
  await insertContract(id, k, null, actor.id, false);
  await syncProfileContract(id);
  await audit(actor.id, 'hrm.rejoin', `${u.name} (@${u.username}) ${returning ? 'quay lại làm' : 'chuyển sang'} cộng tác viên khu vực ${territory}, hưởng ${k.commission_rate}%`);
  return c.json(empView(await get(`${EMP_SELECT} WHERE u.id = ?`, id)));
});

// ---------------------------------------------------------------- thử việc & gia hạn thử việc
const EXT_SELECT = `SELECT x.*, u.name, u.color, rb.name AS requested_by_name, db.name AS decided_by_name, h.hire_date, h.probation_level, h.job_position, h.probation_end
  FROM hr_probation_extensions x JOIN users u ON u.id = x.user_id LEFT JOIN users rb ON rb.id = x.requested_by LEFT JOIN users db ON db.id = x.decided_by
  LEFT JOIN hr_profiles h ON h.user_id = x.user_id`;
/** Người duyệt gia hạn: quản trị viên + Quản lý nhân sự. */
async function probationApprovers() {
  const admins = (await all("SELECT id FROM users WHERE role = 'admin' AND active = 1")).map((x) => x.id);
  return [...new Set([...admins, ...(await hrmSettings()).managers])];
}
/** Đề xuất gia hạn: Quản lý nhân sự, hoặc cấp quản lý (trực tiếp / gián tiếp) của người thử việc. */
async function canRequestExtension(user, userId) {
  return user.id !== userId && ((await isHrManager(user)) || isSubordinate(user.id, userId));
}

r.get('/hrm/employees/:id/probation', async (c) => {
  const user = c.get('user');
  const id = toInt(c.req.param('id'));
  if (!(await canSeeUser(user, id))) throw forbidden();
  const h = await get(`SELECT u.id, IFNULL(h.work_status, 'working') AS work_status, h.hire_date, h.probation_end, h.probation_level, h.job_position
    FROM users u LEFT JOIN hr_profiles h ON h.user_id = u.id WHERE u.id = ?`, id);
  if (!h) throw notFound();
  const info = probationInfo(await probationContext(), h);
  const extensions = await all(`${EXT_SELECT} WHERE x.user_id = ? ORDER BY x.id DESC`, id);
  return c.json({ ...info, work_status: h.work_status, hire_date: h.hire_date, extensions,
    can_request: h.work_status === 'probation' && (await canRequestExtension(user, id)), can_approve: await isHrManager(user) });
});

r.get('/hrm/probation-extensions', async (c) => {
  await requireHr(c);
  const st = c.req.query('status') || 'pending';
  return c.json(await all(`${EXT_SELECT} WHERE x.status = ? ORDER BY x.id DESC LIMIT 200`, st));
});

r.post('/hrm/employees/:id/probation-extensions', async (c) => {
  const user = c.get('user');
  const id = toInt(c.req.param('id'));
  if (!(await canRequestExtension(user, id))) throw forbidden('Chỉ Quản lý nhân sự hoặc cấp quản lý của nhân sự mới đề xuất gia hạn thử việc');
  const h = await get(`SELECT u.name, IFNULL(h.work_status, 'working') AS work_status, h.hire_date, h.probation_end, h.probation_level, h.job_position
    FROM users u LEFT JOIN hr_profiles h ON h.user_id = u.id WHERE u.id = ?`, id);
  if (!h) throw notFound();
  if (h.work_status !== 'probation') throw badRequest(`${h.name} không ở trạng thái thử việc`);
  if (!h.hire_date) throw badRequest('Hồ sơ chưa có ngày bắt đầu — cập nhật trước khi gia hạn');
  if (await get("SELECT 1 FROM hr_probation_extensions WHERE user_id = ? AND status = 'pending'", id)) throw badRequest('Đang có một đề xuất gia hạn chờ duyệt');
  const b = await jsonBody(c);
  const info = probationInfo(await probationContext(), h);
  const cur = h.probation_end || info.standard_end;
  const newEnd = isoDate(b.new_end) || (toInt(b.days) > 0 ? addDays(cur, toInt(b.days)) : null);
  if (!newEnd) throw badRequest('Chọn ngày hết thử việc mới');
  if (newEnd <= cur) throw badRequest('Ngày hết thử việc mới phải sau ngày hiện tại');
  checkProbationEnd({ ...info, end: newEnd });
  const reason = clean(b.reason).slice(0, 2000);
  if (!reason) throw badRequest('Nhập lý do gia hạn');
  const { lastId } = await run('INSERT INTO hr_probation_extensions(user_id, old_end, new_end, reason, requested_by) VALUES (?,?,?,?,?)', id, cur, newEnd, reason, user.id);
  await notify(await probationApprovers(), { actorId: user.id, app: 'hrm', type: 'probation',
    title: `${user.name} đề xuất gia hạn thử việc ${h.name} đến ${newEnd.split('-').reverse().join('/')}`, link: `/hrm/employees/${id}` });
  await audit(user.id, 'hrm.probation', `Đề xuất gia hạn thử việc ${h.name}: ${cur} → ${newEnd}`);
  return c.json(await get(`${EXT_SELECT} WHERE x.id = ?`, lastId), 201);
});

/** Duyệt / từ chối (Quản lý nhân sự, quản trị viên); người đề xuất huỷ được đề xuất của mình khi chưa duyệt. */
r.post('/hrm/probation-extensions/:xid/:action', async (c) => {
  const user = c.get('user');
  const action = c.req.param('action');
  if (!['approve', 'reject', 'cancel'].includes(action)) throw notFound();
  const x = await get(`${EXT_SELECT} WHERE x.id = ?`, toInt(c.req.param('xid')));
  if (!x) throw notFound('Không tìm thấy đề xuất');
  if (x.status !== 'pending') throw badRequest('Đề xuất đã được xử lý');
  const note = clean((await jsonBody(c)).note).slice(0, 2000) || null;
  if (action === 'cancel') {
    if (x.requested_by !== user.id) throw forbidden('Chỉ người đề xuất mới huỷ được');
    await run("UPDATE hr_probation_extensions SET status = 'cancelled', decided_at = datetime('now') WHERE id = ?", x.id);
    return c.json({ ok: true });
  }
  if (!(await isHrManager(user))) throw forbidden('Chỉ Quản lý nhân sự hoặc quản trị viên mới duyệt gia hạn thử việc');
  if (x.requested_by === user.id && user.role !== 'admin') throw forbidden('Không tự duyệt đề xuất của chính mình — cần Quản lý nhân sự khác hoặc quản trị viên');
  if (action === 'approve') {
    checkProbationEnd({ ...probationInfo(await probationContext(), x), end: x.new_end });   // luật / quy định có thể đã đổi
    await batch([
      ["UPDATE hr_probation_extensions SET status = 'approved', decided_by = ?, decided_at = datetime('now'), decision_note = ? WHERE id = ?", [user.id, note, x.id]],
      ["UPDATE hr_profiles SET probation_end = ?, updated_at = datetime('now') WHERE user_id = ?", [x.new_end, x.user_id]],
    ]);
  } else {
    if (!note) throw badRequest('Nhập lý do từ chối');
    await run("UPDATE hr_probation_extensions SET status = 'rejected', decided_by = ?, decided_at = datetime('now'), decision_note = ? WHERE id = ?", user.id, note, x.id);
  }
  const d = x.new_end.split('-').reverse().join('/');
  await notify([x.requested_by, x.user_id], { actorId: user.id, app: 'hrm', type: 'probation',
    title: action === 'approve' ? `${user.name} đã duyệt gia hạn thử việc ${x.name} đến ${d}` : `${user.name} đã từ chối gia hạn thử việc ${x.name}${note ? `: ${note}` : ''}`,
    link: `/hrm/employees/${x.user_id}` });
  await audit(user.id, 'hrm.probation', `${action === 'approve' ? 'Duyệt' : 'Từ chối'} gia hạn thử việc ${x.name} đến ${x.new_end}`);
  return c.json(await get(`${EXT_SELECT} WHERE x.id = ?`, x.id));
});

/** Nhân sự tự bổ sung thông tin nhận lương (CCCD, MST, tài khoản ngân hàng, sổ BHXH) — Quản lý nhân sự được thông báo. */
r.put('/hrm/me/payroll', async (c) => {
  const user = c.get('user');
  if (user.role === 'guest') throw forbidden();
  const b = await jsonBody(c);
  const keys = ['id_number', 'id_issue_date', 'id_issue_place', 'tax_code', 'bank_account', 'insurance_number'].filter((k) => b[k] !== undefined);
  if (!keys.length) throw badRequest('Chưa có thông tin cần cập nhật');
  if (b.id_issue_date && isoDate(b.id_issue_date) === false) throw badRequest('Ngày cấp không hợp lệ');
  if (b.id_number && !/^\d{9}(\d{3})?$/.test(clean(b.id_number))) throw badRequest('Số CCCD gồm 12 chữ số (CMND cũ 9 chữ số)');
  if (b.tax_code && !/^\d{10}(-\d{3})?$/.test(clean(b.tax_code)) && !/^\d{12}$/.test(clean(b.tax_code))) throw badRequest('Mã số thuế gồm 10 chữ số (hoặc số CCCD 12 chữ số)');
  const val = (k) => (k === 'id_issue_date' ? isoDate(b[k]) || null : clean(b[k]).slice(0, 200) || null);
  await run(`INSERT INTO hr_profiles(user_id, ${keys.join(', ')}, updated_at) VALUES (?, ${keys.map(() => '?').join(', ')}, datetime('now'))
    ON CONFLICT(user_id) DO UPDATE SET ${keys.map((k) => `${k} = excluded.${k}`).join(', ')}, updated_at = datetime('now')`, user.id, ...keys.map(val));
  await notify(await probationApprovers(), { actorId: user.id, app: 'hrm', type: 'payroll',
    title: `${user.name} đã cập nhật hồ sơ nhận lương (${keys.map((k) => ({ ...PAYROLL_FIELDS, id_issue_date: 'ngày cấp', id_issue_place: 'nơi cấp' })[k]).join(', ')})`,
    link: `/hrm/employees/${user.id}` });
  await audit(user.id, 'hrm.payroll', `Tự cập nhật hồ sơ nhận lương: ${keys.join(', ')}`);
  return c.json(empView(await get(`${EMP_SELECT} WHERE u.id = ?`, user.id)));
});

r.get('/hrm/employees/:id', async (c) => {
  const id = toInt(c.req.param('id'));
  if (!(await canSeeUser(c.get('user'), id))) throw forbidden();
  const e = await get(`${EMP_SELECT} WHERE u.id = ?`, id);
  if (!e) throw notFound('Nhân sự không tồn tại');
  return c.json(empView(e));
});

r.put('/hrm/employees/:id', async (c) => {
  await requireHr(c);
  const id = toInt(c.req.param('id'));
  const u = await get(`SELECT u.id, u.username, u.role, u.is_owner, u.department_id, IFNULL(h.work_status, 'working') AS work_status,
      h.probation_end, h.hire_date, h.probation_level, h.job_position
    FROM users u LEFT JOIN hr_profiles h ON h.user_id = u.id WHERE u.id = ?`, id);
  if (!u) throw notFound();
  const b = await jsonBody(c);
  if (b.probation_level === undefined) b.probation_level = u.probation_level;   // ô không có trên biểu mẫu thì giữ nguyên
  if (b.probation_level && !PROBATION_LEVELS[b.probation_level]) throw badRequest('Nhóm công việc thử việc không hợp lệ');
  // thử việc: tự tính ngày hết thử việc theo quy định khi để trống; không cho vượt hạn tối đa của luật
  if (b.work_status === 'probation' && b.hire_date && /^\d{4}-\d{2}-\d{2}$/.test(b.hire_date)) {
    const info = probationInfo(await probationContext(), { ...b, probation_end: b.probation_end || null });
    b.probation_level = info.level;
    if (!b.probation_end) b.probation_end = info.standard_end;
    const changed = b.probation_end !== u.probation_end || b.hire_date !== u.hire_date || b.probation_level !== u.probation_level;
    if (changed) checkProbationEnd({ ...info, end: b.probation_end });
  }
  // Phòng ban (đơn vị tổ chức, dùng chung toàn hệ thống) — khác "Văn phòng" (nơi / khối làm việc trên hồ sơ HRM)
  if (b.department_id !== undefined && toInt(b.department_id) !== u.department_id) {
    await setDepartment(c.get('user'), [u], toInt(b.department_id));
  }
  if (b.work_status && !WORK_STATUS.includes(b.work_status)) throw badRequest('Trạng thái không hợp lệ');
  if (b.engagement && !ENGAGEMENTS[b.engagement]) throw badRequest('Hình thức hợp tác không hợp lệ');
  for (const k of DATE_FIELDS) {
    if (b[k] && !/^\d{4}-\d{2}-\d{2}$/.test(b[k])) throw badRequest('Ngày không hợp lệ');
  }
  const vals = HR_FIELDS.map((k) => (b[k] == null || b[k] === '' ? null : String(b[k]).slice(0, 500)));
  vals[HR_FIELDS.indexOf('work_status')] ||= 'working';
  await run(`INSERT INTO hr_profiles(user_id, ${HR_FIELDS.join(', ')}, updated_at) VALUES (?, ${HR_FIELDS.map(() => '?').join(', ')}, datetime('now'))
    ON CONFLICT(user_id) DO UPDATE SET ${HR_FIELDS.map((k) => `${k} = excluded.${k}`).join(', ')}, updated_at = datetime('now')`, id, ...vals);
  // chuyển sang "Đã nghỉ việc": vị trí trong cơ cấu kinh doanh / trưởng phòng để trống cho đến khi có người mới
  const vacated = b.work_status === 'resigned' && u.work_status !== 'resigned' ? await vacateUser(id) : 0;
  // nghỉ việc ⇄ tài khoản Account: tự vô hiệu hoá khi nghỉ việc, tự kích hoạt lại khi đi làm lại
  const account = await syncAccountActive(c.get('user'), u, b.work_status ? b.work_status : 'working');
  await audit(c.get('user').id, 'hrm.update', `Cập nhật hồ sơ nhân sự @${u.username}${vacated ? ` (nghỉ việc, để trống ${vacated} vị trí)` : ''}`
    + (account === 'disabled' ? ' — đã vô hiệu hoá tài khoản' : account === 'enabled' ? ' — đã kích hoạt lại tài khoản' : ''));
  return c.json({ ...empView(await get(`${EMP_SELECT} WHERE u.id = ?`, id)), vacated, account });
});

/**
 * Đồng bộ trạng thái tài khoản theo HRM. Trả về 'disabled' | 'enabled' | 'kept_owner' | 'kept_admin' | 'kept_self' | null.
 * Không khoá: Chủ doanh nghiệp, chính người đang thao tác, tài khoản quản trị (trừ khi người thao tác là quản trị viên).
 */
async function syncAccountActive(actor, u, nextStatus) {
  const was = u.work_status;
  if (nextStatus === was) return null;
  if (nextStatus === 'resigned') {
    if (u.is_owner) return 'kept_owner';
    if (u.id === actor.id) return 'kept_self';
    if (u.role === 'admin' && actor.role !== 'admin') return 'kept_admin';
    const { changes } = await run('UPDATE users SET active = 0 WHERE id = ? AND active = 1', u.id);
    return changes ? 'disabled' : null;
  }
  if (was === 'resigned') {
    if (u.role === 'admin' && actor.role !== 'admin') return 'kept_admin';
    const { changes } = await run('UPDATE users SET active = 1 WHERE id = ? AND active = 0', u.id);
    return changes ? 'enabled' : null;
  }
  return null;
}

async function setDepartment(actor, targets, depId) {
  if (depId && !(await get('SELECT 1 FROM departments WHERE id = ?', depId))) throw badRequest('Phòng ban không tồn tại');
  if (actor.role !== 'admin' && targets.some((t) => t.role === 'admin' || t.is_owner)) {
    throw forbidden('Chỉ quản trị viên mới đổi phòng ban của tài khoản quản trị');
  }
  await run('UPDATE users SET department_id = ? WHERE id IN (SELECT value FROM json_each(?))', depId || null, JSON.stringify(targets.map((t) => t.id)));
}

/**
 * Cập nhật hàng loạt các nhân sự đã chọn: phòng ban, văn phòng, phân loại nhân sự, vị trí công việc, quản lý trực tiếp.
 * Chỉ trường được gửi mới thay đổi.
 */
r.post('/hrm/employees/bulk', async (c) => {
  await requireHr(c);
  const b = await jsonBody(c);
  const ids = idList(b.ids).slice(0, 2000);
  if (!ids.length) throw badRequest('Chưa chọn nhân sự');
  const targets = await all('SELECT id, role, is_owner FROM users WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(ids));
  const done = [];
  if (b.department_id !== undefined) { await setDepartment(c.get('user'), targets, toInt(b.department_id)); done.push('phòng ban'); }
  if (b.manager_id !== undefined) {
    const m = toInt(b.manager_id);
    if (m && !(await get('SELECT 1 FROM users WHERE id = ?', m))) throw badRequest('Quản lý không tồn tại');
    await run('UPDATE users SET manager_id = ? WHERE id IN (SELECT value FROM json_each(?)) AND id <> IFNULL(?, 0)', m || null, JSON.stringify(ids), m);
    done.push('quản lý trực tiếp');
  }
  for (const [k, label] of [['office', 'văn phòng'], ['employee_type', 'phân loại nhân sự'], ['job_position', 'vị trí công việc']]) {
    if (b[k] === undefined) continue;
    const v = String(b[k] ?? '').trim().slice(0, 200) || null;
    await run(`INSERT INTO hr_profiles(user_id, ${k}, updated_at) SELECT value, ?, datetime('now') FROM json_each(?) WHERE true
      ON CONFLICT(user_id) DO UPDATE SET ${k} = excluded.${k}, updated_at = datetime('now')`, v, JSON.stringify(targets.map((t) => t.id)));
    done.push(label);
  }
  if (!done.length) throw badRequest('Chọn thông tin cần cập nhật');
  await audit(c.get('user').id, 'hrm.bulk', `Cập nhật ${done.join(', ')} cho ${targets.length} nhân sự`);
  return c.json({ updated: targets.length, fields: done });
});

r.get('/hrm/stats', async (c) => {
  await requireHr(c);
  const active = "u.active = 1 AND u.role <> 'guest' AND IFNULL(h.work_status, 'working') <> 'resigned'";
  const base = 'FROM users u LEFT JOIN hr_profiles h ON h.user_id = u.id';
  return c.json({
    total: (await get(`SELECT COUNT(*) AS c ${base} WHERE ${active}`)).c,
    collaborators: (await get(`SELECT COUNT(*) AS c ${base} WHERE ${active} AND h.engagement = 'collaborator'`)).c,
    payroll_missing: (await all(`SELECT u.id, u.name, u.color, h.id_number, h.tax_code, h.bank_account, h.insurance_number, h.engagement ${base}
      WHERE ${active} AND ${PAYROLL_MISSING_SQL} ORDER BY u.name COLLATE NOCASE`)).map((e) => ({ id: e.id, name: e.name, color: e.color, missing: payrollMissing(e) })),
    probation_requests: await all(`SELECT x.id AS xid, u.id, u.name, u.color, x.old_end, x.new_end, rb.name AS requested_by_name FROM hr_probation_extensions x
      JOIN users u ON u.id = x.user_id LEFT JOIN users rb ON rb.id = x.requested_by WHERE x.status = 'pending' ORDER BY x.id`),
    by_department: await all(`SELECT IFNULL(d.name, 'Chưa phân phòng') AS name, COUNT(*) AS c ${base} LEFT JOIN departments d ON d.id = u.department_id
      WHERE ${active} GROUP BY d.id ORDER BY c DESC`),
    by_status: await all(`SELECT IFNULL(h.work_status, 'working') AS status, COUNT(*) AS c ${base} WHERE u.active = 1 AND u.role <> 'guest' GROUP BY 1`),
    contracts_expiring: await all(`SELECT u.id, u.name, u.color, h.contract_type, h.contract_end ${base}
      WHERE ${active} AND h.contract_end BETWEEN date('now') AND date('now', '+30 day') ORDER BY h.contract_end`),
    probation_ending: await all(`SELECT u.id, u.name, u.color, h.probation_end ${base}
      WHERE ${active} AND h.probation_end BETWEEN date('now') AND date('now', '+30 day') ORDER BY h.probation_end`),
    birthdays: await all(`SELECT u.id, u.name, u.color, u.birthday ${base}
      WHERE ${active} AND u.birthday IS NOT NULL AND substr(u.birthday, 6, 2) = strftime('%m', 'now') ORDER BY substr(u.birthday, 9, 2)`),
    new_hires: await all(`SELECT u.id, u.name, u.color, h.hire_date ${base}
      WHERE ${active} AND h.hire_date >= date('now', 'start of month') ORDER BY h.hire_date DESC`),
  });
});

r.put('/hrm/settings', requireAdmin, async (c) => {
  const next = { managers: idList((await jsonBody(c)).managers) };
  await setSetting('hrm_settings', JSON.stringify(next));
  await audit(c.get('user').id, 'hrm.settings', `Cập nhật quản lý nhân sự (${next.managers.length} người)`);
  return c.json(next);
});

// ---------------------------------------------------------------- danh mục HRM (Cài đặt → Tổ chức / Nhân sự / Chính sách)
export const CATALOG_DEFAULTS = {
  offices: ['Văn phòng Hà Nội', 'Văn phòng TP. Hồ Chí Minh'],
  positions: ['Giám đốc', 'Trưởng phòng', 'Trưởng nhóm', 'Chuyên viên', 'Nhân viên', 'Thực tập sinh'],
  employee_types: ['Toàn thời gian', 'Bán thời gian', 'Cộng tác viên', 'Thực tập'],
  contract_types: ['Thử việc', 'Xác định thời hạn 12 tháng', 'Xác định thời hạn 24 tháng', 'Xác định thời hạn 36 tháng', 'Không xác định thời hạn', 'Cộng tác viên'],
  doc_types: ['CCCD / Hộ chiếu', 'Sơ yếu lý lịch', 'Bằng cấp / Chứng chỉ', 'Giấy khám sức khoẻ', 'Sổ hộ khẩu / Xác nhận cư trú', 'Quyết định', 'Khác'],
  collab_bases: ['Doanh số bán hàng', 'Doanh thu thuần', 'Lợi nhuận gộp', 'Giá trị hợp đồng giới thiệu'],
  resign_reasons: ['Nghỉ theo nguyện vọng cá nhân', 'Hết hạn hợp đồng', 'Chuyển công tác', 'Không đạt thử việc', 'Kỷ luật', 'Nghỉ hưu', 'Khác'],
  holidays: [],
};
const catalog = () => jsonSetting('hrm_catalog', CATALOG_DEFAULTS);
const cleanList = (v, max = 60) => [...new Set((Array.isArray(v) ? v : String(v || '').split('\n')).map((x) => String(x).trim()).filter(Boolean))].slice(0, max);

/** Danh mục + các giá trị đang dùng trên hồ sơ (VD văn phòng nhập từ Excel chưa có trong danh mục) để lọc / chọn được. */
r.get('/hrm/catalog', async (c) => {
  const cat = await catalog();
  cat.probation = (await probationContext()).pol;
  cat.probation_levels = PROBATION_LEVELS;
  for (const [k, col] of [['offices', 'office'], ['positions', 'job_position'], ['employee_types', 'employee_type']]) {
    const used = (await all(`SELECT DISTINCT ${col} AS v FROM hr_profiles WHERE IFNULL(${col}, '') <> ''`)).map((x) => x.v);
    cat[k] = [...new Set([...(cat[k] || []), ...used])];
  }
  return c.json(cat);
});
r.put('/hrm/catalog', async (c) => {
  await requireHr(c);
  const b = await jsonBody(c);
  const cur = await catalog();
  const next = { ...cur };
  if (b.probation !== undefined) {
    const pb = b.probation || {};
    next.probation = {
      default_level: PROBATION_LEVELS[pb.default_level] ? pb.default_level : 'college',
      // thời gian chuẩn của công ty: 1 … mức tối đa của luật
      days: Object.fromEntries(Object.entries(PROBATION_LEVELS).map(([k, L]) => [k, Math.min(Math.max(1, toInt(pb.days?.[k], L.max)), L.max)])),
      by_position: Object.fromEntries(Object.entries(pb.by_position || {}).filter(([pos, lv]) => String(pos).trim() && PROBATION_LEVELS[lv])
        .slice(0, 100).map(([pos, lv]) => [String(pos).trim().slice(0, 120), lv])),
    };
  }
  for (const k of Object.keys(CATALOG_DEFAULTS)) {
    if (b[k] === undefined) continue;
    next[k] = k === 'holidays'
      ? (Array.isArray(b.holidays) ? b.holidays : []).filter((h) => /^\d{4}-\d{2}-\d{2}$/.test(h?.date || '') && String(h?.name || '').trim())
        .map((h) => ({ date: h.date, name: String(h.name).trim().slice(0, 100) })).sort((a, z) => a.date.localeCompare(z.date)).slice(0, 100)
      : cleanList(b[k]);
  }
  await setSetting('hrm_catalog', JSON.stringify(next));
  await audit(c.get('user').id, 'hrm.catalog', 'Cập nhật danh mục LDL HRM');
  return c.json({ ...next, probation: (await probationContext()).pol, probation_levels: PROBATION_LEVELS });
});

// ---------------------------------------------------------------- hợp đồng lao động
export const CONTRACT_STATUS = { active: 'Đang hiệu lực', ended: 'Đã hết hạn', terminated: 'Đã chấm dứt' };
export const CONTRACT_KINDS = { labor: 'Hợp đồng lao động', collab: 'Thỏa thuận hợp tác' };
export const PAYMENT_CYCLES = { monthly: 'Hàng tháng', quarterly: 'Hàng quý', per_deal: 'Theo từng giao dịch' };
export const COLLAB_CONTRACT_TYPE = 'Thỏa thuận cộng tác viên';
const CONTRACT_SELECT = `SELECT k.id, k.user_id, k.code, k.contract_type, k.start_date, k.end_date, k.salary, k.status, k.note, k.original_name, k.mime, k.size,
    k.kind, k.commission_rate, k.commission_basis, k.payment_cycle, k.scope, k.territory_id, (SELECT t.name FROM territories t WHERE t.id = k.territory_id) AS territory_name,
    k.created_at, u.name, u.color, u.title, d.name AS department_name, h.employee_code
  FROM hr_contracts k JOIN users u ON u.id = k.user_id LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN hr_profiles h ON h.user_id = u.id`;
const contractView = (k) => ({ ...k, status: k.status === 'active' && k.end_date && k.end_date < vnDate() ? 'ended' : k.status });

/** Hợp đồng đang hiệu lực mới nhất → "Loại hợp đồng / Hết hạn HĐ" trên hồ sơ nhân sự. */
const syncContractStmt = (userId) => [`INSERT INTO hr_profiles(user_id, contract_type, contract_end, updated_at)
    SELECT user_id, contract_type, end_date, datetime('now') FROM hr_contracts WHERE user_id = ? AND status = 'active' ORDER BY start_date DESC, id DESC LIMIT 1
    ON CONFLICT(user_id) DO UPDATE SET contract_type = excluded.contract_type, contract_end = excluded.contract_end, updated_at = datetime('now')`, [userId]];
async function syncProfileContract(userId) {
  const [sql, params] = syncContractStmt(userId);
  await run(sql, ...params);
}
/** Người xem hồ sơ nhạy cảm (lương, giấy tờ): chính nhân viên hoặc quản lý nhân sự. */
async function canSeePrivate(viewer, userId) {
  return viewer.id === userId || isHrManager(viewer);
}
function parseContract(b) {
  const type = String(b.contract_type || '').trim() || (b.kind === 'collab' ? COLLAB_CONTRACT_TYPE : '');
  if (!type) throw badRequest('Chọn loại hợp đồng');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.start_date || '')) throw badRequest('Ngày bắt đầu không hợp lệ');
  if (b.end_date && !/^\d{4}-\d{2}-\d{2}$/.test(b.end_date)) throw badRequest('Ngày kết thúc không hợp lệ');
  if (b.end_date && b.end_date < b.start_date) throw badRequest('Ngày kết thúc phải sau ngày bắt đầu');
  const salary = b.salary === '' || b.salary == null ? null : Number(String(b.salary).replace(/[^\d]/g, ''));
  const kind = CONTRACT_KINDS[b.kind] ? b.kind : 'labor';
  let rate = null;
  if (kind === 'collab') {
    const raw = String(b.commission_rate ?? '').trim().replace('%', '').replace(',', '.');
    rate = Number(raw);
    if (!raw || !Number.isFinite(rate) || rate <= 0 || rate > 100) throw badRequest('Tỷ lệ hưởng phải lớn hơn 0 và không quá 100%');
    rate = Math.round(rate * 100) / 100;
  }
  const txt = (v, n) => String(v || '').trim().slice(0, n) || null;
  return {
    kind, commission_rate: rate, commission_basis: kind === 'collab' ? txt(b.commission_basis, 200) : null,
    payment_cycle: kind === 'collab' && PAYMENT_CYCLES[b.payment_cycle] ? b.payment_cycle : null, scope: kind === 'collab' ? txt(b.scope, 2000) : null,
    territory_id: kind === 'collab' ? toInt(b.territory_id) || null : null,
    code: String(b.code || '').trim().slice(0, 60) || null, contract_type: type.slice(0, 120), start_date: b.start_date, end_date: b.end_date || null,
    salary: Number.isFinite(salary) ? salary : null, status: CONTRACT_STATUS[b.status] ? b.status : 'active', note: String(b.note || '').trim().slice(0, 2000) || null,
  };
}

r.get('/hrm/contracts', async (c) => {
  await requireHr(c);
  const q = c.req.query();
  const where = ['1=1'];
  const params = [];
  if (q.q) {
    // nhân viên (chỉ mục tìm kiếm) hoặc số hợp đồng
    const us = await searchClause('user', q.q, 'u.id');
    where.push(`(${us ? us.sql : '0'} OR IFNULL(k.code, '') LIKE ?)`); params.push(`%${q.q.trim()}%`);
  }
  if (q.type) { where.push('k.contract_type = ?'); params.push(q.type); }
  if (CONTRACT_KINDS[q.kind]) { where.push('k.kind = ?'); params.push(q.kind); }
  if (q.status === 'expiring') where.push("k.status = 'active' AND k.end_date BETWEEN date('now') AND date('now', '+30 day')");
  else if (q.status === 'active') where.push("k.status = 'active' AND (k.end_date IS NULL OR k.end_date >= date('now'))");
  else if (q.status === 'ended') where.push("(k.status = 'ended' OR (k.status = 'active' AND k.end_date < date('now')))");
  else if (q.status === 'terminated') where.push("k.status = 'terminated'");
  const rows = await all(`${CONTRACT_SELECT} WHERE ${where.join(' AND ')} ORDER BY k.start_date DESC, k.id DESC LIMIT 1000`, ...params);
  return c.json(rows.map(contractView));
});
r.get('/hrm/employees/:id/contracts', async (c) => {
  const id = toInt(c.req.param('id'));
  if (!(await canSeePrivate(c.get('user'), id))) throw forbidden();
  return c.json((await all(`${CONTRACT_SELECT} WHERE k.user_id = ? ORDER BY k.start_date DESC, k.id DESC`, id)).map(contractView));
});
r.post('/hrm/employees/:id/contracts', async (c) => {
  await requireHr(c);
  const id = toInt(c.req.param('id'));
  const u = await get('SELECT id, name FROM users WHERE id = ?', id);
  if (!u) throw notFound('Nhân sự không tồn tại');
  const { fields, files } = await formBody(c);
  const k = parseContract(fields);
  const [f] = await storeFiles(files.slice(0, 1));
  const lastId = await insertContract(id, k, f, c.get('user').id, fields.close_previous === '1' || fields.close_previous === true);
  await syncProfileContract(id);
  await audit(c.get('user').id, 'hrm.contract', `Thêm ${k.kind === 'collab' ? `thỏa thuận hợp tác (${k.commission_rate}%)` : `hợp đồng "${k.contract_type}"`} cho ${u.name}`);
  return c.json(contractView(await get(`${CONTRACT_SELECT} WHERE k.id = ?`, lastId)), 201);
});
/** Thêm hợp đồng / thỏa thuận; closePrevious: kết thúc các bản cùng loại đang hiệu lực trước đó. */
/** Khu vực của thỏa thuận cộng tác viên phải có trong Cơ cấu kinh doanh. */
async function checkTerritory(k) {
  if (k.territory_id && !(await get('SELECT 1 FROM territories WHERE id = ?', k.territory_id))) throw badRequest('Khu vực không tồn tại trong Cơ cấu kinh doanh');
}
async function insertContract(userId, k, f, actorId, closePrevious) {
  await checkTerritory(k);
  const { lastId } = await run(`INSERT INTO hr_contracts(user_id, code, contract_type, start_date, end_date, salary, status, note, kind, commission_rate, commission_basis,
      payment_cycle, scope, territory_id, filename, original_name, mime, size, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, userId, k.code, k.contract_type, k.start_date,
  k.end_date, k.salary, k.status, k.note, k.kind, k.commission_rate, k.commission_basis, k.payment_cycle, k.scope, k.territory_id,
  f?.filename || null, f?.original_name || null, f?.mime || null, f?.size || null, actorId);
  if (closePrevious) {
    await run("UPDATE hr_contracts SET status = 'ended', updated_at = datetime('now') WHERE user_id = ? AND id <> ? AND status = 'active' AND kind = ?", userId, lastId, k.kind);
  }
  return lastId;
}
async function contractOr404(c) {
  const k = await get('SELECT * FROM hr_contracts WHERE id = ?', toInt(c.req.param('cid')));
  if (!k) throw notFound('Hợp đồng không tồn tại');
  return k;
}
r.put('/hrm/contracts/:cid', async (c) => {
  await requireHr(c);
  const old = await contractOr404(c);
  const { fields, files } = await formBody(c);
  const k = parseContract(fields);
  await checkTerritory(k);
  const [f] = await storeFiles(files.slice(0, 1));
  await run(`UPDATE hr_contracts SET code = ?, contract_type = ?, start_date = ?, end_date = ?, salary = ?, status = ?, note = ?,
    kind = ?, commission_rate = ?, commission_basis = ?, payment_cycle = ?, scope = ?, territory_id = ?, filename = COALESCE(?, filename), original_name = COALESCE(?, original_name), mime = COALESCE(?, mime), size = COALESCE(?, size), updated_at = datetime('now') WHERE id = ?`,
  k.code, k.contract_type, k.start_date, k.end_date, k.salary, k.status, k.note, k.kind, k.commission_rate, k.commission_basis, k.payment_cycle, k.scope, k.territory_id,
  f?.filename || null, f?.original_name || null, f?.mime || null, f?.size || null, old.id);
  if (f && old.filename) await removeFile(old.filename);
  await syncProfileContract(old.user_id);
  return c.json(contractView(await get(`${CONTRACT_SELECT} WHERE k.id = ?`, old.id)));
});
r.delete('/hrm/contracts/:cid', async (c) => {
  await requireHr(c);
  const k = await contractOr404(c);
  await run('DELETE FROM hr_contracts WHERE id = ?', k.id);
  if (k.filename) await removeFile(k.filename);
  await syncProfileContract(k.user_id);
  return c.json({ ok: true });
});
async function contractFile(c) {
  const k = await contractOr404(c);
  if (!(await canSeePrivate(c.get('user'), k.user_id))) throw forbidden();
  if (!k.filename) throw notFound('Hợp đồng chưa có tệp đính kèm');
  return k;
}
r.get('/hrm/contracts/:cid/file', async (c) => sendFile(c, await contractFile(c), c.req.query('inline') === '1'));
r.post('/hrm/contracts/:cid/file/link', async (c) => c.json(await publicFileLink(c, 'hc', await contractFile(c))));

// ---------------------------------------------------------------- phát triển sự nghiệp
export const CAREER_TYPES = { promotion: 'Thăng tiến', raise: 'Điều chỉnh lương', transfer: 'Điều chuyển', reward: 'Khen thưởng', discipline: 'Kỷ luật', rejoin: 'Quay lại làm việc' };
const CAREER_SELECT = `SELECT k.*, u.name, u.color, u.title, d.name AS department_name, cb.name AS created_by_name
  FROM hr_careers k JOIN users u ON u.id = k.user_id LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN users cb ON cb.id = k.created_by`;

r.get('/hrm/careers', async (c) => {
  await requireHr(c);
  const q = c.req.query();
  const where = ['1=1'];
  const params = [];
  if (CAREER_TYPES[q.type]) { where.push('k.type = ?'); params.push(q.type); }
  const us = q.q ? await searchClause('user', q.q, 'u.id') : null;
  if (us) where.push(us.sql);
  if (q.year) { where.push("substr(k.effective_date, 1, 4) = ?"); params.push(String(q.year)); }
  return c.json(await all(`${CAREER_SELECT} WHERE ${where.join(' AND ')} ORDER BY k.effective_date DESC, k.id DESC LIMIT 1000`, ...params));
});
r.get('/hrm/employees/:id/careers', async (c) => {
  const id = toInt(c.req.param('id'));
  if (!(await canSeeUser(c.get('user'), id))) throw forbidden();
  const rows = await all(`${CAREER_SELECT} WHERE k.user_id = ? ORDER BY k.effective_date DESC, k.id DESC`, id);
  // mức lương chỉ nhân viên & quản lý nhân sự xem
  if (!(await canSeePrivate(c.get('user'), id))) for (const x of rows) if (x.type === 'raise') { x.from_value = null; x.to_value = null; }
  return c.json(rows);
});
/**
 * Ghi nhận sự kiện sự nghiệp. apply=true áp dụng ngay vào tài khoản:
 * thăng tiến → đổi chức danh; điều chuyển → đổi phòng ban (to_department_id).
 */
r.post('/hrm/employees/:id/careers', async (c) => {
  await requireHr(c);
  const id = toInt(c.req.param('id'));
  const u = await get('SELECT u.id, u.name, u.title, u.department_id, d.name AS department_name FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = ?', id);
  if (!u) throw notFound('Nhân sự không tồn tại');
  const b = await jsonBody(c);
  if (!CAREER_TYPES[b.type]) throw badRequest('Loại sự kiện không hợp lệ');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.effective_date || '')) throw badRequest('Ngày hiệu lực không hợp lệ');
  let from = String(b.from_value ?? '').trim() || null;
  let to = String(b.to_value ?? '').trim() || null;
  const dep = b.type === 'transfer' && toInt(b.to_department_id) ? await get('SELECT id, name FROM departments WHERE id = ?', toInt(b.to_department_id)) : null;
  if (b.type === 'promotion') from ||= u.title || null;
  if (b.type === 'transfer') { from ||= u.department_name || null; if (dep) to = dep.name; }
  if (['promotion', 'raise', 'transfer'].includes(b.type) && !to) throw badRequest(b.type === 'raise' ? 'Nhập mức lương mới' : b.type === 'promotion' ? 'Nhập chức danh mới' : 'Chọn phòng ban mới');
  if (['reward', 'discipline'].includes(b.type) && !to && !String(b.note || '').trim()) throw badRequest('Nhập nội dung khen thưởng / kỷ luật');
  const { lastId } = await run(`INSERT INTO hr_careers(user_id, type, effective_date, from_value, to_value, decision_no, note, created_by) VALUES (?,?,?,?,?,?,?,?)`,
    id, b.type, b.effective_date, from?.slice(0, 300) || null, to?.slice(0, 300) || null, String(b.decision_no || '').trim().slice(0, 60) || null,
    String(b.note || '').trim().slice(0, 2000) || null, c.get('user').id);
  if (b.apply) {
    if (b.type === 'promotion') await run('UPDATE users SET title = ? WHERE id = ?', to.slice(0, 120), id);
    if (b.type === 'transfer' && dep) await run('UPDATE users SET department_id = ? WHERE id = ?', dep.id, id);
  }
  await audit(c.get('user').id, 'hrm.career', `${CAREER_TYPES[b.type]}: ${u.name}${to ? ` → ${b.type === 'raise' ? '***' : to}` : ''}`);
  return c.json(await get(`${CAREER_SELECT} WHERE k.id = ?`, lastId), 201);
});
r.delete('/hrm/careers/:kid', async (c) => {
  await requireHr(c);
  const { changes } = await run('DELETE FROM hr_careers WHERE id = ?', toInt(c.req.param('kid')));
  if (!changes) throw notFound();
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- hồ sơ giấy tờ nhân viên
const DOC_SELECT = `SELECT g.id, g.user_id, g.doc_type, g.note, g.expires_on, g.original_name, g.mime, g.size, g.created_at, cb.name AS created_by_name
  FROM hr_documents g LEFT JOIN users cb ON cb.id = g.created_by`;
r.get('/hrm/employees/:id/documents', async (c) => {
  const id = toInt(c.req.param('id'));
  if (!(await canSeePrivate(c.get('user'), id))) throw forbidden();
  return c.json(await all(`${DOC_SELECT} WHERE g.user_id = ? ORDER BY g.doc_type, g.id DESC`, id));
});
/** Quản lý nhân sự tải giấy tờ cho mọi người; nhân viên tự bổ sung giấy tờ của chính mình. */
r.post('/hrm/employees/:id/documents', async (c) => {
  const id = toInt(c.req.param('id'));
  const user = c.get('user');
  if (!(await canSeePrivate(user, id))) throw forbidden();
  const { fields, files } = await formBody(c);
  if (!files.length) throw badRequest('Chọn tệp giấy tờ');
  const type = String(fields.doc_type || '').trim() || 'Khác';
  if (fields.expires_on && !/^\d{4}-\d{2}-\d{2}$/.test(fields.expires_on)) throw badRequest('Ngày hết hạn không hợp lệ');
  const stored = await storeFiles(files);
  for (const f of stored) {
    await run(`INSERT INTO hr_documents(user_id, doc_type, note, expires_on, filename, original_name, mime, size, created_by) VALUES (?,?,?,?,?,?,?,?,?)`,
      id, type.slice(0, 120), String(fields.note || '').trim().slice(0, 500) || null, fields.expires_on || null, f.filename, f.original_name, f.mime, f.size, user.id);
  }
  await audit(user.id, 'hrm.document', `Tải ${stored.length} giấy tờ "${type}" (nhân sự #${id})`);
  return c.json(await all(`${DOC_SELECT} WHERE g.user_id = ? ORDER BY g.doc_type, g.id DESC`, id), 201);
});
async function docOr404(c) {
  const g = await get('SELECT * FROM hr_documents WHERE id = ?', toInt(c.req.param('did')));
  if (!g || !(await canSeePrivate(c.get('user'), g.user_id))) throw notFound('Giấy tờ không tồn tại');
  return g;
}
r.delete('/hrm/documents/:did', async (c) => {
  const g = await docOr404(c);
  const user = c.get('user');
  if (!(await isHrManager(user)) && g.created_by !== user.id) throw forbidden('Chỉ quản lý nhân sự hoặc người tải lên được xoá');
  await run('DELETE FROM hr_documents WHERE id = ?', g.id);
  await removeFile(g.filename);
  return c.json({ ok: true });
});
r.get('/hrm/documents/:did', async (c) => sendFile(c, await docOr404(c), c.req.query('inline') === '1'));
r.post('/hrm/documents/:did/link', async (c) => c.json(await publicFileLink(c, 'hd', await docOr404(c))));

// ---------------------------------------------------------------- báo cáo nhân sự
r.get('/hrm/report', async (c) => {
  await requireHr(c);
  const active = "u.active = 1 AND u.role <> 'guest' AND IFNULL(h.work_status, 'working') <> 'resigned'";
  const base = 'FROM users u LEFT JOIN hr_profiles h ON h.user_id = u.id';
  const group = (col, label) => all(`SELECT IFNULL(NULLIF(${col}, ''), '${label}') AS name, COUNT(*) AS c ${base} WHERE ${active} GROUP BY 1 ORDER BY c DESC`);
  const today = vnDate();
  const year = today.slice(0, 4);
  const [byType, byOffice, byGender, byContract, byPosition, people, hires, resigns, careers, bySales, byRegion, byIndustry] = await Promise.all([
    group('h.employee_type', 'Chưa phân loại'), group('h.office', 'Chưa có văn phòng'), group('h.gender', 'Chưa rõ'),
    group('h.contract_type', 'Chưa có hợp đồng'), group('h.job_position', 'Chưa có vị trí'),
    all(`SELECT u.birthday, h.hire_date ${base} WHERE ${active}`),
    all(`SELECT substr(h.hire_date, 1, 7) AS month, COUNT(*) AS c ${base} WHERE u.role <> 'guest' AND h.hire_date >= date('now', 'start of month', '-11 month') GROUP BY 1`),
    all(`SELECT substr(h.resign_date, 1, 7) AS month, COUNT(*) AS c ${base} WHERE u.role <> 'guest' AND h.resign_date >= date('now', 'start of month', '-11 month') GROUP BY 1`),
    all("SELECT type, COUNT(*) AS c FROM hr_careers WHERE substr(effective_date, 1, 4) = ? GROUP BY type", year),
    all(`SELECT u.sales_role AS role, COUNT(*) AS c ${base} WHERE ${active} AND u.sales_role IS NOT NULL GROUP BY 1`),
    // nhân sự kinh doanh theo miền (tính cả người phụ trách khu vực, tỉnh thuộc miền; mỗi người một lần)
    all(`WITH RECURSIVE tree(id, region_id) AS (SELECT id, id FROM territories WHERE level = 'region'
        UNION ALL SELECT x.id, tree.region_id FROM territories x JOIN tree ON x.parent_id = tree.id)
      SELECT r.name, COUNT(DISTINCT tm.user_id) AS c FROM territories r JOIN tree ON tree.region_id = r.id
        JOIN territory_members tm ON tm.territory_id = tree.id JOIN users u ON u.id = tm.user_id LEFT JOIN hr_profiles h ON h.user_id = u.id
      WHERE ${active} GROUP BY r.id ORDER BY r.sort`),
    all(`SELECT tm.industry, COUNT(DISTINCT tm.user_id) AS c FROM territory_members tm JOIN users u ON u.id = tm.user_id
      LEFT JOIN hr_profiles h ON h.user_id = u.id WHERE ${active} GROUP BY 1`),
  ]);
  const industries = (await salesSettings()).industries;
  const years = (from) => (from ? (Date.parse(today) - Date.parse(from)) / (365.25 * 864e5) : null);
  const bucket = (list, edges) => {
    const out = edges.map(([label, lo, hi]) => ({ name: label, c: list.filter((y) => y != null && y >= lo && y < hi).length }));
    const unknown = list.filter((y) => y == null || y < 0).length;
    return unknown ? [...out, { name: 'Chưa cập nhật', c: unknown }] : out;
  };
  const seniority = people.map((p) => years(p.hire_date));
  const ages = people.map((p) => years(p.birthday));
  const months = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - i);
    const m = d.toISOString().slice(0, 7);
    months.push({ month: m, hires: hires.find((x) => x.month === m)?.c || 0, resigns: resigns.find((x) => x.month === m)?.c || 0 });
  }
  const total = people.length;
  const resigned12 = months.reduce((s, m) => s + m.resigns, 0);
  return c.json({
    total, year,
    by_sales: SALES_ORDER.map((k) => ({ name: k.replace('_', ' '), c: bySales.find((x) => x.role === k)?.c || 0 })).filter((x) => x.c),
    by_region: byRegion,
    by_industry: [...industries.map((x) => ({ name: x.name, c: byIndustry.find((y) => y.industry === x.code)?.c || 0 })),
      { name: 'Phụ trách chung', c: byIndustry.find((y) => !y.industry)?.c || 0 }].filter((x) => x.c),
    by_type: byType, by_office: byOffice, by_gender: byGender, by_contract: byContract, by_position: byPosition,
    seniority: bucket(seniority, [['Dưới 1 năm', 0, 1], ['1 – 3 năm', 1, 3], ['3 – 5 năm', 3, 5], ['5 – 10 năm', 5, 10], ['Trên 10 năm', 10, 99]]),
    ages: bucket(ages, [['Dưới 25', 0, 25], ['25 – 34', 25, 35], ['35 – 44', 35, 45], ['45 – 54', 45, 55], ['Từ 55', 55, 120]]),
    avg_seniority: seniority.filter((x) => x != null).length ? Math.round((seniority.filter((x) => x != null).reduce((a, z) => a + z, 0) / seniority.filter((x) => x != null).length) * 10) / 10 : null,
    turnover: months,
    turnover_rate: total ? Math.round((resigned12 / (total + resigned12)) * 1000) / 10 : 0,
    careers: Object.entries(CAREER_TYPES).map(([k, name]) => ({ type: k, name, c: careers.find((x) => x.type === k)?.c || 0 })),
  });
});

// ================================================================ Timeoff
// Đơn nghỉ = đề xuất trong nhóm nghỉ (leave_policies); tính ngày × ca, quỹ và luật ở ../leave.js.

/** Bản ghi nghỉ dạng phẳng cho Timeoff / Checkin (mọi nhóm nghỉ). */
const leaveRecords = (_st, opts = {}) => leaveRequests(opts);

/** Nghỉ trong một ngày (gộp các đơn): { kind, id, session: 'full' | 'am' | 'pm', value }. */
function leaveOn(leaves, date) {
  const hits = leaves.flatMap((l) => l.items.filter((i) => i.date === date).map((i) => ({ ...i, l })));
  if (!hits.length) return null;
  const value = Math.min(1, hits.reduce((n, h) => n + h.value, 0));
  const session = value >= 1 ? 'full' : hits.every((h) => h.session === 'am') ? 'am' : hits.every((h) => h.session === 'pm') ? 'pm' : 'full';
  return { kind: hits[0].l.kind, id: hits[0].l.id, session, value, paid: hits.every((h) => h.l.paid), work: hits.every((h) => h.l.work_time) };
}

const yearOf = (c) => toInt(c.req.query('year')) || Number(vnDate().slice(0, 4));
const LEAVE_STATUSES = ['approved', 'pending', 'rejected', 'returned', 'cancelled'];

/** Nhóm nghỉ người dùng được tạo đơn: { id, name, type, color, paid, funds… }. */
async function leaveGroupsFor(user) {
  const rows = await all(`SELECT g.id, g.name, g.description, g.visibility, p.*, t.name AS type_name, t.color AS type_color, t.sort AS type_sort
    FROM leave_policies p JOIN request_groups g ON g.id = p.group_id LEFT JOIN leave_types t ON t.id = p.type_id
    WHERE g.active = 1 ORDER BY IFNULL(t.sort, 99), g.id`); // trong mỗi loại: theo thứ tự tạo nhóm (VD ≤ 1 ngày → 1,5–3 → > 3 → đột xuất)
  const out = [];
  for (const g of rows) {
    if (g.visibility === 'private' && user.role !== 'admin') {
      const ok = await get(`SELECT 1 FROM request_group_members m WHERE m.group_id = ? AND (m.user_id = ? OR m.department_id IN
        (SELECT department_id FROM users WHERE id = ? UNION SELECT department_id FROM user_departments WHERE user_id = ?))`, g.id, user.id, user.id, user.id);
      if (!ok) continue;
    }
    out.push({ ...normalizePolicy(g), id: g.id, name: g.name, description: g.description });
  }
  return out;
}

r.get('/timeoff/summary', async (c) => {
  const user = c.get('user');
  const year = yearOf(c);
  const uid = toInt(c.req.query('user_id')) || user.id;
  if (!(await canSeeUser(user, uid))) throw forbidden();
  const st = await timeoffSettings();
  const ctx = await leaveContext();
  const records = (await leaveRequests({ userId: uid, statuses: LEAVE_STATUSES, ctx })).filter((x) => x.year === year);
  const funds = await balancesOf(uid, year, { ctx });
  const pn = funds.find((f) => f.code === 'PN') || { total: st.annual_days, used: 0, pending: 0, remaining: st.annual_days };
  const cyc = cycleOf(vnDate(), st.cycle_start_day);
  return c.json({
    year, funds, quota: pn.total, used: pn.used, pending: pn.pending, remaining: pn.remaining,
    available: Math.max(0, Math.round((funds.reduce((n, f) => n + f.remaining - f.pending, 0)) * 100) / 100),
    cycle: { ...cyc, approved: records.filter((x) => x.status === 'approved' && x.from >= cyc.start && x.from <= cyc.end).length },
    records, groups: await leaveGroupsFor(user), group_id: st.group_id, count_saturday: st.count_saturday, saturday: st.saturday,
  });
});

r.get('/timeoff/calendar', async (c) => {
  if (!(await seesAllLeave(c.get('user')))) throw forbidden('Chỉ quản trị nhân sự hoặc chủ doanh nghiệp mới xem được lịch nghỉ công ty');
  const month = /^\d{4}-\d{2}$/.test(c.req.query('month') || '') ? c.req.query('month') : vnDate().slice(0, 7);
  const recs = await leaveRequests({ from: `${month}-01`, to: `${month}-31` });
  return c.json({ month, items: recs.map(({ reason, alloc, warnings, ...x }) => x) });
});

/** Quỹ ngày nghỉ của mọi nhân sự trong năm (một lần đọc sổ cái + đơn, không truy vấn theo từng người). */
r.get('/timeoff/balances', async (c) => {
  await requireHr(c);
  const st = await timeoffSettings();
  const year = yearOf(c);
  const funds = (await leaveFunds()).filter((f) => f.active);
  const users = await all(`SELECT u.id, u.name, u.color, d.name AS department_name FROM users u LEFT JOIN departments d ON d.id = u.department_id
    WHERE u.active = 1 AND u.role <> 'guest' ORDER BY u.name COLLATE NOCASE`);
  const ledger = await all('SELECT user_id, fund_id, kind, SUM(delta) AS s FROM leave_ledger WHERE year = ? GROUP BY user_id, fund_id, kind', year);
  const recs = (await leaveRequests({ statuses: ['approved', 'pending'] })).filter((x) => x.year === year);
  const r2 = (n) => Math.round(n * 100) / 100;
  return c.json({ year, annual_days: st.annual_days, funds: funds.map((f) => ({ id: f.id, code: f.code, name: f.name, annual_days: f.annual_days })),
    items: users.map((u) => {
      const mine = recs.filter((x) => x.user_id === u.id);
      const by = Object.fromEntries(funds.map((f) => {
        const g = ledger.find((x) => x.user_id === u.id && x.fund_id === f.id && x.kind === 'grant');
        const adj = ledger.filter((x) => x.user_id === u.id && x.fund_id === f.id && x.kind !== 'grant').reduce((n, x) => n + x.s, 0);
        const total = r2((g ? g.s : f.annual_days) + adj);
        const used = r2(mine.filter((x) => x.status === 'approved').reduce((n, x) => n + (x.alloc[f.code] || 0), 0));
        const pending = r2(mine.filter((x) => x.status === 'pending').reduce((n, x) => n + (x.alloc[f.code] || 0), 0));
        return [f.code, { granted: r2(g ? g.s : f.annual_days), adjusted: r2(adj), total, used, pending, remaining: r2(total - used) }];
      }));
      const pn = by.PN || { total: st.annual_days, used: 0, remaining: st.annual_days };
      return { ...u, funds: by, quota: pn.total, used: pn.used, remaining: pn.remaining,
        unpaid: r2(mine.filter((x) => x.status === 'approved' && !x.paid).reduce((n, x) => n + x.days, 0)) };
    }) });
});

const fundByCode = async (code) => {
  const f = await get('SELECT * FROM leave_funds WHERE code = ?', String(code || 'PN').toUpperCase());
  if (!f) throw badRequest('Quỹ ngày nghỉ không tồn tại');
  return f;
};

/** Cấp quỹ năm cho một người (thay số cấp cũ của quỹ đó). */
r.put('/timeoff/quota', async (c) => {
  await requireHr(c);
  const b = await jsonBody(c);
  const uid = toInt(b.user_id);
  const year = toInt(b.year);
  const days = Number(b.days);
  if (!uid || !year || !(days >= 0 && days <= 365)) throw badRequest('Dữ liệu không hợp lệ');
  const f = await fundByCode(b.fund);
  await batch([
    ["DELETE FROM leave_ledger WHERE user_id = ? AND fund_id = ? AND year = ? AND kind = 'grant'", [uid, f.id, year]],
    ["INSERT INTO leave_ledger(user_id, fund_id, year, kind, delta, note, created_by) VALUES (?,?,?, 'grant', ?, ?, ?)", [uid, f.id, year, days, `Cấp quỹ ${f.name} năm ${year}`, c.get('user').id]],
  ]);
  if (f.code === 'PN') await run('INSERT INTO leave_quotas(user_id, year, days) VALUES (?,?,?) ON CONFLICT DO UPDATE SET days = excluded.days', uid, year, days);
  return c.json({ ok: true });
});

/** Điều chỉnh quỹ (cộng / trừ), bắt buộc ghi lý do — VD cộng nghỉ bù sau khi làm thêm ngày lễ. */
r.post('/timeoff/adjust', async (c) => {
  await requireHr(c);
  const b = await jsonBody(c);
  const uid = toInt(b.user_id);
  const year = toInt(b.year) || Number(vnDate().slice(0, 4));
  const delta = Number(String(b.delta ?? '').replace(',', '.'));
  const note = String(b.note || '').trim().slice(0, 500);
  if (!uid || !(await get('SELECT 1 FROM users WHERE id = ?', uid))) throw badRequest('Nhân sự không tồn tại');
  if (!delta || Math.abs(delta) > 365) throw badRequest('Số ngày điều chỉnh không hợp lệ');
  if (!note) throw badRequest('Vui lòng nhập lý do điều chỉnh');
  const f = await fundByCode(b.fund);
  await run("INSERT INTO leave_ledger(user_id, fund_id, year, kind, delta, note, created_by) VALUES (?,?,?, 'adjust', ?, ?, ?)", uid, f.id, year, delta, note, c.get('user').id);
  await audit(c.get('user').id, 'timeoff.adjust', `Điều chỉnh quỹ ${f.name} ${delta > 0 ? '+' : ''}${delta} ngày cho #${uid}: ${note}`);
  return c.json({ ok: true });
});

/** Sổ cái quỹ của một người: cấp, điều chỉnh và các đơn đã trừ. */
r.get('/timeoff/ledger', async (c) => {
  const user = c.get('user');
  const uid = toInt(c.req.query('user_id')) || user.id;
  if (!(await canSeeUser(user, uid))) throw forbidden();
  const year = yearOf(c);
  const rows = await all(`SELECT l.id, l.kind, l.delta, l.note, l.created_at, f.code, f.name AS fund_name, u.name AS by_name FROM leave_ledger l
    JOIN leave_funds f ON f.id = l.fund_id LEFT JOIN users u ON u.id = l.created_by WHERE l.user_id = ? AND l.year = ? ORDER BY l.created_at, l.id`, uid, year);
  const used = (await leaveRequests({ userId: uid, statuses: ['approved'] })).filter((x) => x.year === year)
    .flatMap((x) => Object.entries(x.alloc).map(([code, d]) => ({ kind: 'request', request_id: x.id, code, delta: -d, note: x.title, created_at: x.from })));
  return c.json({ year, items: [...rows, ...used].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))) });
});

// ---------------- cấu hình (quản trị viên): loại phép, quỹ, ca làm, cấu hình nhóm nghỉ
r.get('/timeoff/config', async (c) => {
  const st = await timeoffSettings();
  await leaveGroupIds(); // tạo cấu hình mặc định cho nhóm nghỉ phép cũ nếu chưa có
  const groups = await all(`SELECT g.id, g.name, g.description, g.active, g.flow, g.manager_approval, g.sla_hours, p.*,
      (SELECT COUNT(*) FROM requests q WHERE q.group_id = g.id) AS request_count
    FROM leave_policies p JOIN request_groups g ON g.id = p.group_id ORDER BY g.name`);
  return c.json({
    settings: st,
    types: await all('SELECT * FROM leave_types ORDER BY sort, id'),
    funds: await leaveFunds(),
    shifts: await all('SELECT * FROM work_shifts ORDER BY sort, start_time, id'),
    groups: groups.map((g) => ({ ...normalizePolicy(g), id: g.id, name: g.name, description: g.description, active: !!g.active, flow: g.flow,
      manager_approval: !!g.manager_approval, sla_hours: g.sla_hours, request_count: g.request_count })),
  });
});

const HEX = /^#[0-9a-f]{6}$/i;
const cleanName = (v, max = 80) => String(v || '').trim().slice(0, max);

/** Thay danh sách theo mảng gửi lên: dòng có id → sửa, không id → thêm, dòng không còn trong mảng → xoá (hoặc tắt nếu đang dùng). */
async function syncList(table, rows, toRow, inUse) {
  const cur = await all(`SELECT id FROM ${table}`);
  const keep = new Set(rows.filter((x) => toInt(x.id)).map((x) => toInt(x.id)));
  for (const x of cur) {
    if (keep.has(x.id)) continue;
    if (inUse && (await inUse(x.id))) await run(`UPDATE ${table} SET active = 0 WHERE id = ?`, x.id);
    else await run(`DELETE FROM ${table} WHERE id = ?`, x.id);
  }
  for (const [i, x] of rows.entries()) {
    const v = { ...toRow(x), sort: i + 1 };
    const cols = Object.keys(v);
    if (toInt(x.id) && cur.some((y) => y.id === toInt(x.id))) await run(`UPDATE ${table} SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...cols.map((k) => v[k]), toInt(x.id));
    else await run(`INSERT INTO ${table}(${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...cols.map((k) => v[k]));
  }
}

r.put('/timeoff/types', requireAdmin, async (c) => {
  const rows = (await jsonBody(c)).items;
  if (!Array.isArray(rows) || !rows.length || rows.length > 30) throw badRequest('Danh sách loại phép không hợp lệ');
  if (rows.some((x) => !cleanName(x.name))) throw badRequest('Loại phép cần có tên');
  await syncList('leave_types', rows, (x) => ({ name: cleanName(x.name), color: HEX.test(x.color || '') ? x.color : null }));
  await audit(c.get('user').id, 'timeoff.types', 'Cập nhật loại phép');
  return c.json(await all('SELECT * FROM leave_types ORDER BY sort, id'));
});

r.put('/timeoff/funds', requireAdmin, async (c) => {
  const rows = (await jsonBody(c)).items;
  if (!Array.isArray(rows) || rows.length > 20) throw badRequest('Danh sách quỹ không hợp lệ');
  const codes = rows.map((x) => String(x.code || '').trim().toUpperCase());
  if (codes.some((x) => !/^[A-Z0-9_]{1,10}$/.test(x))) throw badRequest('Mã quỹ chỉ gồm chữ in hoa / số, tối đa 10 ký tự');
  if (new Set(codes).size !== codes.length) throw badRequest('Mã quỹ bị trùng');
  if (rows.some((x) => !cleanName(x.name) || !(Number(x.annual_days) >= 0 && Number(x.annual_days) <= 365))) throw badRequest('Quỹ cần có tên và số ngày cấp mỗi năm 0–365');
  await syncList('leave_funds', rows, (x) => ({ code: String(x.code).trim().toUpperCase(), name: cleanName(x.name), annual_days: Number(x.annual_days), active: x.active === false ? 0 : 1 }),
    async (id) => !!(await get('SELECT 1 FROM leave_ledger WHERE fund_id = ?', id)));
  await audit(c.get('user').id, 'timeoff.funds', 'Cập nhật quỹ ngày nghỉ');
  return c.json(await leaveFunds());
});

r.put('/timeoff/shifts', requireAdmin, async (c) => {
  const rows = (await jsonBody(c)).items;
  const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!Array.isArray(rows) || !rows.length || rows.length > 10) throw badRequest('Cần 1–10 ca làm');
  if (rows.some((x) => !cleanName(x.name) || !HM.test(x.start_time || '') || !HM.test(x.end_time || '') || !(Number(x.value) > 0 && Number(x.value) <= 1))) {
    throw badRequest('Ca làm cần tên, giờ bắt đầu / kết thúc (HH:MM) và số công 0–1');
  }
  await syncList('work_shifts', rows, (x) => ({ name: cleanName(x.name), start_time: x.start_time, end_time: x.end_time, value: Number(x.value), active: x.active === false ? 0 : 1 }),
    async () => true); // ca đã có trong đơn cũ: chỉ tắt, không xoá
  await audit(c.get('user').id, 'timeoff.shifts', 'Cập nhật ca làm');
  return c.json(await all('SELECT * FROM work_shifts ORDER BY sort, start_time, id'));
});

/** Gắn / sửa cấu hình nghỉ cho một nhóm đề xuất. */
r.put('/timeoff/policies/:gid', requireAdmin, async (c) => {
  const gid = toInt(c.req.param('gid'));
  if (!(await get('SELECT 1 FROM request_groups WHERE id = ?', gid))) throw notFound('Nhóm đề xuất không tồn tại');
  const b = await jsonBody(c);
  const typeId = toInt(b.type_id);
  if (typeId && !(await get('SELECT 1 FROM leave_types WHERE id = ?', typeId))) throw badRequest('Loại phép không tồn tại');
  const known = (await leaveFunds()).map((f) => f.code);
  const funds = [...new Set((Array.isArray(b.funds) ? b.funds : []).map((x) => String(x).toUpperCase()))].filter((x) => known.includes(x));
  const optNum = (v, lo, hi, int = true) => {
    if (v === '' || v === null || v === undefined) return null;
    const n = int ? toInt(v) : Number(String(v).replace(',', '.'));
    if (n === null || Number.isNaN(n) || n < lo || n > hi) throw badRequest('Giá trị luật nhóm không hợp lệ');
    return n;
  };
  const v = {
    type_id: typeId, code: cleanName(b.code, 12) || null, color: HEX.test(b.color || '') ? b.color : null, paid: b.paid === false ? 0 : 1, funds: JSON.stringify(funds),
    limit_balance: b.limit_balance ? 1 : 0, rule_mode: RULE_MODES.includes(b.rule_mode) ? b.rule_mode : 'warn',
    min_advance_days: optNum(b.min_advance_days, -365, 365), max_days: optNum(b.max_days, 0.5, 30, false), max_per_cycle: optNum(b.max_per_cycle, 1, 100),
    confirm: b.confirm ? 1 : 0, allow_proxy: b.allow_proxy === false ? 0 : 1, work_time: b.work_time ? 1 : 0,
  };
  const cols = Object.keys(v);
  await run(`INSERT INTO leave_policies(group_id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})
    ON CONFLICT(group_id) DO UPDATE SET ${cols.map((k) => `${k} = excluded.${k}`).join(', ')}`, gid, ...cols.map((k) => v[k]));
  await audit(c.get('user').id, 'timeoff.policy', `Cấu hình nhóm nghỉ #${gid}`);
  return c.json(await policyOf(gid));
});

/** Bỏ cấu hình nghỉ (nhóm trở lại thành nhóm đề xuất thường; đơn cũ không bị xoá). */
r.delete('/timeoff/policies/:gid', requireAdmin, async (c) => {
  await run('DELETE FROM leave_policies WHERE group_id = ?', toInt(c.req.param('gid')));
  return c.json({ ok: true });
});

// ---------------- T2: tất cả đề xuất (theo vai trò), xác nhận, khoá kỳ, nhắc, xuất Excel
/** Trạng thái hiển thị của đơn nghỉ: thêm "chờ xác nhận" / "đã xác nhận" sau khi duyệt. */
const leaveStage = (x) => (x.status !== 'approved' || !x.confirm_required ? x.status : x.confirmed_at ? 'confirmed' : 'to_confirm');

/** Đơn nghỉ người xem được thấy + bộ lọc (dùng chung cho danh sách và xuất Excel). */
async function leaveList(user, q) {
  const hr = await isHrManager(user);
  const wide = await seesAllLeave(user);
  const all_ = await leaveRequests({ statuses: LEAVE_STATUSES });
  const subs = new Set((await all(`SELECT u.id FROM users u WHERE ${underSql('u.id')}`, user.id)).map((x) => x.id));
  const approving = new Set((await all('SELECT request_id FROM request_approvers WHERE user_id = ?', user.id)).map((x) => x.request_id));
  const turn = new Set((await all(`SELECT a.request_id FROM request_approvers a JOIN requests q ON q.id = a.request_id WHERE a.user_id = ? AND a.status = 'pending' AND q.status = 'pending'
    AND (q.flow = 'any' OR a.step = (SELECT MIN(step) FROM request_approvers x WHERE x.request_id = q.id AND x.status = 'pending'))`, user.id)).map((x) => x.request_id));
  const following = new Set((await all('SELECT request_id FROM request_followers WHERE user_id = ?', user.id)).map((x) => x.request_id));
  // nhân viên: đơn của mình + đơn mình duyệt / theo dõi; quản trị HRM, chủ doanh nghiệp: toàn bộ
  const visible = all_.filter((x) => wide || x.user_id === user.id || approving.has(x.id) || following.has(x.id));
  const role = q.role || 'all';
  const byRole = visible.filter((x) => ({
    all: true, mine: x.user_id === user.id, to_me: approving.has(x.id), my_turn: turn.has(x.id), managed: wide && subs.has(x.user_id),
    confirm: hr && leaveStage(x) === 'to_confirm', following: following.has(x.id),
  }[role] ?? true));
  const fq = fold(String(q.q || '').trim());
  const gid = toInt(q.group_id);
  const uid = toInt(q.user_id);
  const from = /^\d{4}-\d{2}-\d{2}$/.test(q.from || '') ? q.from : null;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(q.to || '') ? q.to : null;
  const filtered = byRole.filter((x) => (!gid || x.group_id === gid) && (!uid || x.user_id === uid) && (!from || x.to >= from) && (!to || x.from <= to)
    && (!fq || fold(`${x.title} ${x.name} ${x.group_name}`).includes(fq)));
  const counts = {};
  for (const x of filtered) { const s = leaveStage(x); counts[s] = (counts[s] || 0) + 1; }
  const status = q.status || '';
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const overdue = (x) => x.status === 'pending' && x.deadline_at && x.deadline_at < now;
  counts.my_turn = filtered.filter((x) => turn.has(x.id)).length;
  counts.overdue = filtered.filter(overdue).length;
  const items = filtered.filter((x) => !status || leaveStage(x) === status || (status === 'approved' && ['to_confirm', 'confirmed'].includes(leaveStage(x)))
    || (status === 'my_turn' && turn.has(x.id)) || (status === 'overdue' && overdue(x)))
    .map((x) => ({ ...x, stage: leaveStage(x), my_turn: turn.has(x.id), overdue: !!overdue(x) }));
  const sort = q.sort || 'created';
  items.sort((a, b) => (sort === 'start' ? b.from.localeCompare(a.from) : sort === 'name' ? a.name.localeCompare(b.name, 'vi') : String(b.created_at).localeCompare(String(a.created_at))));
  return { hr, items, counts, total: filtered.length };
}

/**
 * Báo cáo đề xuất nghỉ (Base Timeoff › Báo cáo / Thống kê): trong khoảng ngày, theo loại phép / nhóm / nhân sự.
 * Phạm vi như danh sách (quản trị HRM, chủ doanh nghiệp: tất cả; nhân viên: đơn của mình + đơn liên quan). Số ngày tính phần nằm trong khoảng.
 */
r.get('/timeoff/report', async (c) => {
  const user = c.get('user');
  const q = c.req.query();
  const from = /^\d{4}-\d{2}-\d{2}$/.test(q.from || '') ? q.from : `${vnDate().slice(0, 7)}-01`;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(q.to || '') ? q.to : vnDate();
  const { items } = await leaveList(user, { role: q.role || 'all', group_id: q.group_id, from, to });
  const r2 = (n) => Math.round(n * 100) / 100;
  const daysIn = (x) => x.items.filter((i) => i.date >= from && i.date <= to).reduce((n, i) => n + i.value, 0);
  const done = (x) => ['approved', 'to_confirm', 'confirmed'].includes(x.stage);
  const bucket = (keyOf, labelOf, extra = () => ({})) => {
    const m = new Map();
    for (const x of items) {
      const k = keyOf(x);
      if (!m.has(k)) m.set(k, { key: k, label: labelOf(x), ...extra(x), requests: 0, approved: 0, pending: 0, rejected: 0, days: 0, paid: 0, unpaid: 0, people: new Set() });
      const b = m.get(k);
      b.requests++;
      if (done(x)) { const d = daysIn(x); b.approved++; b.days += d; b[x.paid ? 'paid' : 'unpaid'] += d; b.people.add(x.user_id); }
      else if (x.stage === 'pending') b.pending++;
      else if (['rejected', 'returned', 'cancelled'].includes(x.stage)) b.rejected++;
    }
    return [...m.values()].map((b) => ({ ...b, days: r2(b.days), paid: r2(b.paid), unpaid: r2(b.unpaid), people: b.people.size })).sort((a, b) => b.days - a.days || b.requests - a.requests);
  };
  const byType = bucket((x) => x.type_id || 0, (x) => x.type_name || 'Khác', (x) => ({ color: x.color_type }));
  const byGroup = bucket((x) => x.group_id, (x) => x.group_name, (x) => ({ color: x.color_type, type: x.type_name }));
  const byUser = bucket((x) => x.user_id, (x) => x.name, (x) => ({ color: x.color, department: x.department_name }));
  const byDay = {};
  for (const x of items.filter(done)) for (const i of x.items) if (i.date >= from && i.date <= to) byDay[i.date] = r2((byDay[i.date] || 0) + i.value);
  const total = byType.reduce((t, b) => ({ requests: t.requests + b.requests, approved: t.approved + b.approved, pending: t.pending + b.pending, rejected: t.rejected + b.rejected,
    days: r2(t.days + b.days), paid: r2(t.paid + b.paid), unpaid: r2(t.unpaid + b.unpaid) }), { requests: 0, approved: 0, pending: 0, rejected: 0, days: 0, paid: 0, unpaid: 0 });
  total.people = new Set(items.filter(done).map((x) => x.user_id)).size;
  return c.json({ from, to, total, by_type: byType, by_group: byGroup, by_user: byUser, by_day: byDay });
});

/** Nhóm nghỉ người dùng tạo được (menu trái của Timeoff, nút Tạo đề xuất). */
r.get('/timeoff/groups', async (c) => c.json({ groups: await leaveGroupsFor(c.get('user')), is_hr: await isHrManager(c.get('user')), see_all: await seesAllLeave(c.get('user')),
  shifts: await all('SELECT id, name, start_time, end_time, value FROM work_shifts ORDER BY sort, start_time, id'), types: await all('SELECT * FROM leave_types ORDER BY sort, id') }));

r.get('/timeoff/requests', async (c) => {
  const user = c.get('user');
  const q = c.req.query();
  const { hr, items, counts, total } = await leaveList(user, q);
  const limit = q.all === '1' ? 3000 : 20; // all=1: lưới Tổng quan
  const page = Math.max(1, toInt(q.page) || 1);
  return c.json({ is_hr: hr, counts, total, filtered: items.length, page, limit, items: items.slice((page - 1) * limit, page * limit).map(({ alloc, ...x }) => ({ ...x, alloc })) });
});

const STAGE_TEXT = { pending: 'Đang chờ duyệt', approved: 'Đã phê duyệt', to_confirm: 'Chờ xác nhận', confirmed: 'Đã xác nhận', rejected: 'Đã từ chối', returned: 'Đã trả lại', cancelled: 'Đã huỷ' };
const leaveCsvCell = (v) => `"${String(v ?? '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
const csv = (rows, name) => new Response(`﻿${rows.map((r2) => r2.map(leaveCsvCell).join(',')).join('\r\n')}`, {
  headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"` },
});
const dmy = (d) => (d ? d.split('-').reverse().join('/') : '');

/** Xuất Excel (CSV): theo đơn, theo ca (mỗi ngày × ca một dòng) hoặc tổng hợp ngày nghỉ theo nhân sự. */
r.get('/timeoff/export', async (c) => {
  const user = c.get('user');
  const q = c.req.query();
  const { items } = await leaveList(user, q);
  const kind = q.kind || 'request';
  const shifts = Object.fromEntries((await all('SELECT id, name, start_time, end_time FROM work_shifts')).map((s) => [s.id, s]));
  const codes = Object.fromEntries((await all('SELECT user_id, employee_code FROM hr_profiles')).map((x) => [x.user_id, x.employee_code]));
  const tag = `${q.from || ''}${q.to ? `_${q.to}` : ''}` || vnDate();
  if (kind === 'shift') {
    const rows = [['Mã NV', 'Nhân sự', 'Phòng ban', 'Nhóm', 'Ngày', 'Ca', 'Số công', 'Có lương', 'Trạng thái', 'Mã đề xuất']];
    for (const x of items) {
      for (const i of x.items) {
        if ((q.from && i.date < q.from) || (q.to && i.date > q.to)) continue;
        const label = i.shifts?.length ? i.shifts.map((id) => (shifts[id] ? `${shifts[id].start_time}-${shifts[id].end_time}` : `#${id}`)).join(' · ') : 'Cả ngày';
        rows.push([codes[x.user_id], x.name, x.department_name, x.group_name, dmy(i.date), label, i.value, x.paid ? 'Có' : 'Không', STAGE_TEXT[x.stage], x.id]);
      }
    }
    return csv(rows, `don-nghi-theo-ca-${tag}.csv`);
  }
  if (kind === 'summary') {
    const by = new Map();
    const types = [...new Set(items.map((x) => x.type_name || x.group_name))];
    for (const x of items.filter((y) => ['approved', 'to_confirm', 'confirmed'].includes(y.stage))) {
      const days = x.items.filter((i) => (!q.from || i.date >= q.from) && (!q.to || i.date <= q.to)).reduce((n, i) => n + i.value, 0);
      if (!by.has(x.user_id)) by.set(x.user_id, { name: x.name, dep: x.department_name, paid: 0, unpaid: 0, t: {} });
      const u = by.get(x.user_id);
      u[x.paid ? 'paid' : 'unpaid'] += days;
      u.t[x.type_name || x.group_name] = (u.t[x.type_name || x.group_name] || 0) + days;
    }
    const rows = [['Mã NV', 'Nhân sự', 'Phòng ban', ...types, 'Có lương', 'Không lương', 'Tổng']];
    for (const [id, u] of by) rows.push([codes[id], u.name, u.dep, ...types.map((t) => u.t[t] || 0), u.paid, u.unpaid, u.paid + u.unpaid]);
    return csv(rows, `tong-hop-ngay-nghi-${tag}.csv`);
  }
  const rows = [['Mã đề xuất', 'Tiêu đề', 'Mã NV', 'Nhân sự', 'Phòng ban', 'Nhóm', 'Loại phép', 'Từ ngày', 'Đến ngày', 'Số ngày', 'Trừ quỹ', 'Có lương', 'Lý do', 'Trạng thái', 'Ngày tạo', 'Tạo hộ bởi']];
  for (const x of items) {
    rows.push([x.id, x.title, codes[x.user_id], x.name, x.department_name, x.group_name, x.type_name, dmy(x.from), dmy(x.to), x.days,
      Object.entries(x.alloc).map(([k, v]) => `${k} ${v}`).join('; '), x.paid ? 'Có' : 'Không', x.reason, STAGE_TEXT[x.stage], String(x.created_at).slice(0, 10), x.proxy_by?.name || '']);
  }
  return csv(rows, `don-nghi-${tag}.csv`);
});

/** Nhân sự xác nhận đơn nghỉ đã duyệt (nhóm bật "Cần nhân sự xác nhận"). */
r.post('/timeoff/requests/:id/confirm', async (c) => {
  const user = c.get('user');
  await requireHr(c);
  const id = toInt(c.req.param('id'));
  const q = await get('SELECT id, title, status, group_id, creator_id, data FROM requests WHERE id = ?', id);
  const lv = q ? leaveOfRequest(q) : null;
  if (!lv) throw notFound('Đơn nghỉ không tồn tại');
  const policy = await policyOf(q.group_id);
  if (!policy?.confirm) throw badRequest('Nhóm nghỉ này không cần xác nhận');
  if (q.status !== 'approved') throw badRequest('Chỉ xác nhận đơn đã được duyệt');
  const st = await timeoffSettings();
  if (st.confirm_after_end && vnDate() <= lv.to) throw badRequest(`Chỉ xác nhận sau khi kết thúc ngày nghỉ cuối cùng (${dmy(lv.to)})`);
  const note = String((await jsonBody(c)).note || '').trim().slice(0, 500) || null;
  const { changes } = await run('INSERT OR IGNORE INTO leave_confirmations(request_id, user_id, note) VALUES (?,?,?)', id, user.id, note);
  if (!changes) throw badRequest('Đơn đã được xác nhận');
  await logActivity('request', id, user.id, 'confirmed', `Nhân sự xác nhận đơn nghỉ${note ? `: ${note}` : ''}`);
  await notify(q.creator_id, { actorId: user.id, app: 'timeoff', type: 'approved', title: `${user.name} đã xác nhận đơn nghỉ "${q.title}"`, link: `/request/${id}` });
  return c.json({ ok: true });
});

/** Khoá kỳ đã chốt công (tháng): không tạo / sửa / duyệt / huỷ đơn nghỉ trong kỳ. */
r.get('/timeoff/locks', async (c) => c.json(await all('SELECT l.month, l.locked_at, u.name AS by_name FROM leave_locks l LEFT JOIN users u ON u.id = l.locked_by ORDER BY l.month DESC')));
r.post('/timeoff/locks', requireAdmin, async (c) => {
  const month = String((await jsonBody(c)).month || '');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw badRequest('Tháng không hợp lệ (YYYY-MM)');
  await run('INSERT OR IGNORE INTO leave_locks(month, locked_by) VALUES (?,?)', month, c.get('user').id);
  await audit(c.get('user').id, 'timeoff.lock', `Khoá đơn nghỉ kỳ ${month}`);
  return c.json({ ok: true });
});
r.delete('/timeoff/locks/:month', requireAdmin, async (c) => {
  await run('DELETE FROM leave_locks WHERE month = ?', c.req.param('month'));
  await audit(c.get('user').id, 'timeoff.unlock', `Mở khoá đơn nghỉ kỳ ${c.req.param('month')}`);
  return c.json({ ok: true });
});

/** Nhắc phê duyệt (người đến lượt duyệt) / nhắc xác nhận (nhân sự) cho các đơn nghỉ đang chờ. */
r.post('/timeoff/remind', async (c) => {
  const user = c.get('user');
  await requireHr(c);
  const kind = (await jsonBody(c)).kind === 'confirm' ? 'confirm' : 'approve';
  const recs = await leaveRequests({ statuses: kind === 'approve' ? ['pending'] : ['approved'] });
  if (kind === 'approve') {
    const ids = recs.map((x) => x.id);
    const rows = ids.length ? await all(`SELECT a.user_id, a.request_id FROM request_approvers a JOIN requests q ON q.id = a.request_id
      WHERE a.request_id IN (SELECT value FROM json_each(?)) AND a.status = 'pending'
      AND (q.flow = 'any' OR a.step = (SELECT MIN(step) FROM request_approvers x WHERE x.request_id = q.id AND x.status = 'pending'))`, JSON.stringify(ids)) : [];
    const per = new Map();
    for (const x of rows) per.set(x.user_id, [...(per.get(x.user_id) || []), x.request_id]);
    for (const [uid, list] of per) {
      await notify(uid, { actorId: user.id, app: 'timeoff', type: 'approval', title: `Nhắc duyệt: ${list.length} đơn nghỉ đang chờ bạn duyệt`, link: list.length === 1 ? `/request/${list[0]}` : '/timeoff/all?role=my_turn' });
    }
    return c.json({ people: per.size, requests: rows.length ? new Set(rows.map((x) => x.request_id)).size : 0 });
  }
  const wait = recs.filter((x) => leaveStage(x) === 'to_confirm');
  const hrIds = [...new Set([...(await hrmSettings()).managers, ...(await all("SELECT id FROM users WHERE role = 'admin' AND active = 1")).map((x) => x.id)])];
  if (wait.length) await notify(hrIds, { actorId: user.id, app: 'timeoff', type: 'approval', title: `Nhắc xác nhận: ${wait.length} đơn nghỉ đã duyệt chờ nhân sự xác nhận`, link: '/timeoff/all?role=confirm' });
  return c.json({ people: wait.length ? hrIds.length : 0, requests: wait.length });
});

r.get('/timeoff/settings', async (c) => c.json(await timeoffSettings()));
r.put('/timeoff/settings', requireAdmin, async (c) => {
  const b = await jsonBody(c);
  const gid = toInt(b.group_id);
  if (gid && !(await get('SELECT 1 FROM request_groups WHERE id = ?', gid))) throw badRequest('Nhóm đề xuất không tồn tại');
  const days = Number(b.annual_days);
  const eg = toInt(b.early_group_id);
  if (eg && !(await get('SELECT 1 FROM request_groups WHERE id = ?', eg))) throw badRequest('Nhóm đề xuất không tồn tại');
  const cycle = toInt(b.cycle_start_day) || 1;
  const next = { group_id: gid, early_group_id: eg || null, annual_days: days >= 0 && days <= 365 ? days : 12,
    saturday: SATURDAY_MODES.includes(b.saturday) ? b.saturday : b.count_saturday ? 'full' : 'off',
    cycle_start_day: Math.min(28, Math.max(1, cycle)), auto_deduct: b.auto_deduct !== false, confirm_after_end: !!b.confirm_after_end,
    cancel_roles: Object.fromEntries(Object.keys(CANCEL_ROLES).map((k) => [k, !!b.cancel_roles?.[k]])) };
  await setSetting('timeoff_settings', JSON.stringify(next));
  // quỹ Phép năm theo số ngày mặc định
  await run("UPDATE leave_funds SET annual_days = ? WHERE code = 'PN'", next.annual_days);
  await audit(c.get('user').id, 'timeoff.settings', 'Cập nhật cài đặt LDL Timeoff');
  return c.json(next);
});

// ================================================================ Checkin
function evaluate(rec, st) {
  const inMin = rec.check_in_at ? vnMinutes(rec.check_in_at) : null;
  const outMin = rec.check_out_at ? vnMinutes(rec.check_out_at) : null;
  return {
    ...rec,
    in_time: inMin === null ? null : `${String(Math.floor(inMin / 60)).padStart(2, '0')}:${String(inMin % 60).padStart(2, '0')}`,
    out_time: outMin === null ? null : `${String(Math.floor(outMin / 60)).padStart(2, '0')}:${String(outMin % 60).padStart(2, '0')}`,
    late_minutes: inMin !== null ? Math.max(0, inMin - hm(st.start) - st.grace) : 0,
    early_minutes: outMin !== null ? Math.max(0, hm(st.end) - outMin) : 0,
    hours: inMin !== null && outMin !== null ? Math.round(((outMin - inMin) / 60) * 100) / 100 : null,
  };
}

async function checkIpForCheckin(c, st) {
  if (!st.ip_only || !st.ip_rules.length) return;
  const ip = clientIp(c);
  if (!st.ip_rules.some((x) => ipMatches(ip, x))) throw forbidden(`Chỉ chấm công được từ mạng công ty (IP hiện tại: ${ip || 'không xác định'})`);
}

const isMobileUa = (ua) => /Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(ua || '');
const MAX_CHECKIN_PHOTO = 10 * 1024 * 1024;

/** Quy tắc chụp ảnh áp cho nhân viên: theo văn phòng trên hồ sơ HRM và việc có thuộc đội sales hay không. */
async function photoRuleFor(userId, st) {
  const u = await get('SELECT u.sales_role, h.office FROM users u LEFT JOIN hr_profiles h ON h.user_id = u.id WHERE u.id = ?', userId);
  const office = String(u?.office || '').trim();
  const sales = !!u?.sales_role;
  const rule = (st.photo_rules || []).find((x) => x.office === office);
  return { required: !!rule && (sales ? !!rule.sales : !!rule.staff), sales, office: office || null };
}

function parseGeo(f) {
  const lat = Number(f.lat); const lng = Number(f.lng);
  if (f.lat === undefined || f.lat === '' || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const acc = Number(f.accuracy);
  return { lat, lng, accuracy: Number.isFinite(acc) && acc >= 0 ? Math.round(acc) : null };
}

/** Chấm công vào / ra. Trên điện thoại, nếu văn phòng của nhân viên bật quy tắc chụp ảnh thì bắt buộc kèm ảnh + vị trí. */
async function punch(c, kind) {
  const user = c.get('user');
  const st = await checkinSettings();
  const { fields, files } = await formBody(c);
  const mobile = fields.mobile === '1' || fields.mobile === true || isMobileUa(c.req.header('user-agent'));
  const rule = await photoRuleFor(user.id, st);
  const needPhoto = mobile && rule.required;
  const geo = parseGeo(fields);
  const photo = files[0] || null;
  if (photo && (!/^image\//.test(photo.type || '') || photo.size > MAX_CHECKIN_PHOTO)) throw badRequest('Ảnh chấm công không hợp lệ (chỉ nhận ảnh, tối đa 10MB)');
  if (needPhoto && !photo) throw badRequest('Văn phòng của bạn yêu cầu chụp ảnh khi chấm công bằng điện thoại');
  if (needPhoto && !geo) throw badRequest('Cần bật định vị (GPS) để chấm công bằng điện thoại');
  // Đội sales làm việc bên ngoài: ảnh + vị trí thay cho yêu cầu mạng công ty.
  if (!(needPhoto && rule.sales)) await checkIpForCheckin(c, st);

  const date = vnDate();
  const existing = await get('SELECT * FROM checkins WHERE user_id = ? AND date = ?', user.id, date);
  if (kind === 'in' && existing?.check_in_at) throw badRequest('Hôm nay bạn đã chấm công vào');
  if (kind === 'out' && !existing?.check_in_at) throw badRequest('Bạn chưa chấm công vào hôm nay');
  const [stored] = photo ? await storeFiles([photo]) : [];
  const extra = [stored?.filename ?? null, geo?.lat ?? null, geo?.lng ?? null, geo?.accuracy ?? null, mobile ? 1 : 0];
  if (kind === 'in') {
    const note = String(fields.note || '').slice(0, 300) || null;
    await run(`INSERT INTO checkins(user_id, date, check_in_at, ip, note, in_photo, in_lat, in_lng, in_accuracy, in_mobile) VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(user_id, date) DO UPDATE SET check_in_at = excluded.check_in_at, ip = excluded.ip, in_photo = excluded.in_photo,
        in_lat = excluded.in_lat, in_lng = excluded.in_lng, in_accuracy = excluded.in_accuracy, in_mobile = excluded.in_mobile`,
    user.id, date, utcStamp(), clientIp(c), note, ...extra);
  } else {
    if (existing.out_photo) removeFile(existing.out_photo); // chấm công ra lại: thay ảnh cũ
    await run('UPDATE checkins SET check_out_at = ?, out_photo = ?, out_lat = ?, out_lng = ?, out_accuracy = ?, out_mobile = ? WHERE id = ?',
      utcStamp(), ...extra, existing.id);
  }
  return c.json(evaluate(await get('SELECT * FROM checkins WHERE user_id = ? AND date = ?', user.id, date), st));
}

r.get('/checkin/today', async (c) => {
  const user = c.get('user');
  const st = await checkinSettings();
  const date = vnDate();
  const rec = await get('SELECT * FROM checkins WHERE user_id = ? AND date = ?', user.id, date);
  return c.json({ date, now: utcStamp(), settings: { start: st.start, end: st.end, grace: st.grace, ip_only: st.ip_only },
    photo: await photoRuleFor(user.id, st), record: rec ? evaluate(rec, st) : null, ip: clientIp(c) });
});

r.post('/checkin/in', (c) => punch(c, 'in'));
r.post('/checkin/out', (c) => punch(c, 'out'));

r.get('/checkin/:id/photo/:kind', async (c) => {
  const kind = c.req.param('kind');
  if (kind !== 'in' && kind !== 'out') throw notFound();
  const rec = await get('SELECT * FROM checkins WHERE id = ?', toInt(c.req.param('id')));
  if (!rec?.[`${kind}_photo`]) throw notFound('Không có ảnh chấm công');
  if (!(await canSeeUser(c.get('user'), rec.user_id))) throw forbidden();
  return sendFile(c, { filename: rec[`${kind}_photo`], original_name: `cham-cong-${rec.date}-${kind === 'in' ? 'vao' : 'ra'}.jpg`, mime: 'image/jpeg' }, true);
});

/** Đề xuất đi muộn / về sớm / ra ngoài giữa giờ đã duyệt (nhóm cấu hình trong Timeoff, mặc định theo tên). */
async function earlyRecords(st, { userId = null, from = null, to = null } = {}) {
  if (!st.early_group_id) return [];
  const where = ['q.group_id = ?', "q.status = 'approved'"];
  const params = [st.early_group_id];
  if (userId) { where.push('q.creator_id = ?'); params.push(userId); }
  const rows = await all(`SELECT q.id, q.data, q.creator_id FROM requests q WHERE ${where.join(' AND ')}`, ...params);
  return rows.map((q) => {
    let d = {};
    try { d = JSON.parse(q.data || '{}'); } catch { d = {}; }
    const k = String(d.kind || '').toLowerCase();
    return { id: q.id, user_id: q.creator_id, date: d.date || null, kind: d.kind || 'Về sớm', type: /muộn|muon/.test(k) ? 'late' : /ra ngoài|ra ngoai|giữa giờ/.test(k) ? 'out' : 'early',
      time_from: d.time_from || null, time_to: d.time_to || null };
  }).filter((x) => x.date && (!from || x.date >= from) && (!to || x.date <= to));
}

/** Miễn đi muộn / về sớm khi có nghỉ nửa ngày hoặc đề xuất đi muộn / về sớm đã duyệt cho ngày đó. */
function excuse(rec, date, leaves, permits) {
  const lv = leaveOn(leaves, date);
  const half = lv && lv.session !== 'full' ? lv.session : null;
  const ps = permits.filter((p) => p.date === date);
  const lateOk = half === 'am' || ps.some((p) => p.type === 'late');
  const earlyOk = half === 'pm' || ps.some((p) => p.type === 'early');
  const reasons = [half === 'am' && 'Nghỉ buổi sáng', half === 'pm' && 'Nghỉ buổi chiều', ...ps.map((p) => `${p.kind}${p.time_from ? ` ${p.time_from}` : ''}${p.time_to ? `–${p.time_to}` : ''} (đề xuất #${p.id})`)].filter(Boolean);
  return { ...rec, late_minutes: lateOk ? 0 : rec.late_minutes, early_minutes: earlyOk ? 0 : rec.early_minutes,
    excused_late: lateOk && rec.late_minutes > 0 ? rec.late_minutes : 0, excused_early: earlyOk && rec.early_minutes > 0 ? rec.early_minutes : 0, excuse: reasons.join('; ') || null };
}

async function monthData(uid, month, st) {
  const tst = await timeoffSettings();
  const recs = await all('SELECT * FROM checkins WHERE user_id = ? AND date LIKE ? ORDER BY date', uid, `${month}-%`);
  const leaves = (await leaveRecords(tst, { userId: uid, statuses: ['approved'], from: `${month}-01`, to: `${month}-31` }));
  const permits = await earlyRecords(tst, { userId: uid, from: `${month}-01`, to: `${month}-31` });
  const map = Object.fromEntries(recs.map((x) => [x.date, excuse(evaluate(x, st), x.date, leaves, permits)]));
  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const today = vnDate();
  const days = [];
  let late = 0; let worked = 0; let hours = 0; let absent = 0; let leaveCount = 0; let leavePaid = 0; let leaveUnpaid = 0;
  for (let d = 1; d <= daysInMonth; d++) {
    const date = `${month}-${String(d).padStart(2, '0')}`;
    const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
    const workday = dow !== 0 && (dow !== 6 || st.work_saturday);
    const rec = map[date] || null;
    const leave = leaveOn(leaves, date);
    const half = leave && leave.session !== 'full' ? leave.session : null;
    let status = 'off';
    const lvValue = leave ? (leave.value < 1 ? leave.value : half ? 0.5 : 1) : 0;
    if (!rec?.check_in_at && leave?.work && workday) { status = 'work_out'; worked++; days.push({ date, dow, workday, status, record: rec, leave: { kind: leave.kind, id: leave.id, session: half || 'full', paid: true, work: true }, permits: [] }); continue; }
    if (rec?.check_in_at) { status = rec.late_minutes > 0 ? 'late' : 'ok'; worked++; hours += rec.hours || 0; if (rec.late_minutes > 0) late++; if (leave && !leave.work && lvValue < 1 && workday) { leaveCount += lvValue; if (leave.paid) leavePaid += lvValue; else leaveUnpaid += lvValue; } }
    else if (leave && workday) { status = 'leave'; leaveCount += lvValue; if (leave.paid) leavePaid += lvValue; else leaveUnpaid += lvValue; }
    else if (workday && date < today) { status = 'absent'; absent++; }
    else if (workday) status = 'upcoming';
    days.push({ date, dow, workday, status, record: rec, leave: leave ? { kind: leave.kind, id: leave.id, session: half || 'full', paid: leave.paid } : null,
      permits: permits.filter((p) => p.date === date).map((p) => ({ id: p.id, kind: p.kind, from: p.time_from, to: p.time_to })) });
  }
  const r2 = (n) => Math.round(n * 100) / 100;
  return { month, days, summary: { worked, late, absent, leave: r2(leaveCount), leave_paid: r2(leavePaid), leave_unpaid: r2(leaveUnpaid), hours: r2(hours) } };
}

r.get('/checkin/month', async (c) => {
  const user = c.get('user');
  const uid = toInt(c.req.query('user_id')) || user.id;
  if (!(await canSeeUser(user, uid))) throw forbidden();
  const month = /^\d{4}-\d{2}$/.test(c.req.query('month') || '') ? c.req.query('month') : vnDate().slice(0, 7);
  return c.json(await monthData(uid, month, await checkinSettings()));
});

r.get('/checkin/team', async (c) => {
  const user = c.get('user');
  const st = await checkinSettings();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(c.req.query('date') || '') ? c.req.query('date') : vnDate();
  const hr = await isHrManager(user);
  const users = await all(`SELECT u.id, u.name, u.color, u.title, d.name AS department_name FROM users u LEFT JOIN departments d ON d.id = u.department_id
    WHERE u.active = 1 AND u.role <> 'guest' ${hr ? '' : `AND ${underSql('u.id')}`} ORDER BY u.name COLLATE NOCASE`, ...(hr ? [] : [user.id]));
  const recs = await all('SELECT * FROM checkins WHERE date = ?', date);
  const tst = await timeoffSettings();
  const leaves = await leaveRecords(tst, { statuses: ['approved'], from: date, to: date });
  const permits = await earlyRecords(tst, { from: date, to: date });
  const byUser = Object.fromEntries(recs.map((x) => [x.user_id, excuse(evaluate(x, st), date, leaves.filter((l) => l.user_id === x.user_id), permits.filter((p) => p.user_id === x.user_id))]));
  const label = (l) => (l ? `${l.kind}${l.session !== 'full' ? ` (${l.session === 'am' ? 'buổi sáng' : 'buổi chiều'})` : ''}` : null);
  return c.json({ date, is_hr: hr, items: users.map((u) => ({ ...u, record: byUser[u.id] || null, leave: label(leaveOn(leaves.filter((l) => l.user_id === u.id), date)),
    permit: permits.filter((p) => p.user_id === u.id).map((p) => `${p.kind} ${p.time_from || ''}${p.time_to ? `–${p.time_to}` : ''}`.trim()).join('; ') || null })) });
});

r.get('/checkin/export', async (c) => {
  await requireHr(c);
  const st = await checkinSettings();
  const month = /^\d{4}-\d{2}$/.test(c.req.query('month') || '') ? c.req.query('month') : vnDate().slice(0, 7);
  const users = await all("SELECT u.id, u.name, u.username, d.name AS department_name FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.active = 1 AND u.role <> 'guest' ORDER BY u.name");
  const esc = (v) => `"${String(v ?? '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
  const lines = [['Nhân viên', 'Tài khoản', 'Phòng ban', 'Ngày công', 'Đi muộn', 'Vắng', 'Nghỉ phép', 'Nghỉ có lương', 'Nghỉ không lương', 'Tổng giờ'].map(esc).join(',')];
  for (const u of users) {
    const { summary: s } = await monthData(u.id, month, st);
    lines.push([u.name, u.username, u.department_name, s.worked, s.late, s.absent, s.leave, s.leave_paid, s.leave_unpaid, s.hours].map(esc).join(','));
  }
  return new Response(`﻿${lines.join('\r\n')}`, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="cham-cong-${month}.csv"` } });
});

r.get('/checkin/settings', async (c) => c.json(await checkinSettings()));
r.put('/checkin/settings', requireAdmin, async (c) => {
  const b = await jsonBody(c);
  const time = (v, d) => (/^\d{2}:\d{2}$/.test(v || '') ? v : d);
  const rules = (Array.isArray(b.ip_rules) ? b.ip_rules : String(b.ip_rules || '').split(/[\n,]/)).map((x) => x.trim()).filter(Boolean);
  const bad = rules.filter((x) => !validIpRule(x));
  if (bad.length) throw badRequest(`Dải IP không hợp lệ: ${bad.join(', ')}`);
  const next = { start: time(b.start, '08:30'), end: time(b.end, '17:30'), grace: Math.min(120, Math.max(0, toInt(b.grace, 10))),
    ip_only: !!b.ip_only && rules.length > 0, ip_rules: rules, work_saturday: b.work_saturday !== false,
    photo_rules: [...new Map((Array.isArray(b.photo_rules) ? b.photo_rules : [])
      .map((x) => ({ office: String(x?.office || '').trim().slice(0, 100), staff: !!x?.staff, sales: !!x?.sales }))
      .filter((x) => x.staff || x.sales).map((x) => [x.office, x])).values()].slice(0, 100) };
  await setSetting('checkin_settings', JSON.stringify(next));
  await audit(c.get('user').id, 'checkin.settings', 'Cập nhật cài đặt LDL Checkin');
  return c.json(next);
});

/**
 * Nhắc việc HRM (chạy 08:00 mỗi ngày): mỗi mốc chỉ nhắc một lần (bảng hr_reminders).
 *  - Hạn đánh giá thử việc: trước 7 ngày, 3 ngày, đúng ngày, quá hạn chưa đánh giá → Quản lý nhân sự + quản lý trực tiếp
 *  - Hợp đồng lao động / thỏa thuận cộng tác viên sắp hết hạn: trước 30, 15, 7 ngày và đúng ngày → Quản lý nhân sự + quản lý trực tiếp
 *  - Hồ sơ nhận lương còn thiếu: nhắc chính nhân sự mỗi tuần; Quản lý nhân sự nhận bản tổng hợp
 */
export async function hrmReminders(now = new Date()) {
  const today = vnDate(now);
  const fmt = (d) => d.split('-').reverse().join('/');
  const left = (d) => dayDiff(today, d);
  const bucket = (n, steps) => (n < 0 ? 'overdue' : steps.find((x) => n <= x));
  const sent = new Set((await all("SELECT key FROM hr_reminders WHERE sent_at >= datetime('now', '-400 day')")).map((x) => x.key));
  const hr = await probationApprovers();
  const out = { probation: 0, contracts: 0, payroll: 0 };
  const fresh = [];
  const send = async (key, ids, title, link, type) => {
    if (sent.has(key)) return false;
    sent.add(key); fresh.push(key);
    await notify(ids, { app: 'hrm', type, title, link });
    return true;
  };
  const alive = "u.active = 1 AND IFNULL(h.work_status, 'working') <> 'resigned'";

  // 1. hạn đánh giá thử việc
  for (const p of await all(`SELECT u.id, u.name, u.manager_id, h.probation_end FROM users u JOIN hr_profiles h ON h.user_id = u.id
      WHERE ${alive} AND h.work_status = 'probation' AND h.probation_end IS NOT NULL AND h.probation_end <= date(?, '+7 day') AND h.probation_end >= date(?, '-30 day')`, today, today)) {
    const n = left(p.probation_end);
    const b = bucket(n, [0, 3, 7]);
    const title = b === 'overdue' ? `Quá hạn đánh giá thử việc: ${p.name} — hết thử việc ${fmt(p.probation_end)}, cần đánh giá và cập nhật trạng thái`
      : n === 0 ? `Hôm nay hết thử việc: ${p.name} — cần đánh giá thử việc`
        : `Sắp đến hạn đánh giá thử việc: ${p.name} — hết thử việc ${fmt(p.probation_end)} (còn ${n} ngày)`;
    if (await send(`prob:${p.id}:${p.probation_end}:${b}`, [...hr, p.manager_id], title, `/hrm/employees/${p.id}`, 'probation')) out.probation++;
  }
  // 2. hợp đồng / thỏa thuận sắp hết hạn (bản đang hiệu lực)
  for (const k of await all(`SELECT k.id, k.kind, k.contract_type, k.end_date, u.id AS uid, u.name, u.manager_id FROM hr_contracts k
      JOIN users u ON u.id = k.user_id LEFT JOIN hr_profiles h ON h.user_id = u.id
      WHERE ${alive} AND k.status = 'active' AND k.end_date IS NOT NULL AND k.end_date BETWEEN ? AND date(?, '+30 day')`, today, today)) {
    const n = left(k.end_date);
    const what = k.kind === 'collab' ? 'Thỏa thuận hợp tác' : `Hợp đồng "${k.contract_type}"`;
    const title = n === 0 ? `${what} của ${k.name} hết hạn hôm nay — cần gia hạn / ký mới hoặc chấm dứt`
      : `${what} của ${k.name} sắp hết hạn: ${fmt(k.end_date)} (còn ${n} ngày)`;
    if (await send(`ct:${k.id}:${k.end_date}:${bucket(n, [0, 7, 15, 30])}`, [...hr, k.manager_id], title, `/hrm/employees/${k.uid}`, 'contract')) out.contracts++;
  }
  // 3. hồ sơ nhận lương còn thiếu — mỗi tuần một lần (theo tuần ISO)
  const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 3 - ((d.getUTCDay() + 6) % 7));
  const week = `${d.getUTCFullYear()}-W${String(1 + Math.round((d - new Date(Date.UTC(d.getUTCFullYear(), 0, 4))) / 6048e5)).padStart(2, '0')}`;
  const missing = (await all(`SELECT u.id, u.name, h.id_number, h.tax_code, h.bank_account, h.insurance_number, h.engagement FROM users u
      LEFT JOIN hr_profiles h ON h.user_id = u.id WHERE ${alive} AND u.role <> 'guest' AND ${PAYROLL_MISSING_SQL}`)).map((e) => ({ ...e, miss: payrollMissing(e) }));
  for (const e of missing) {
    if (await send(`pay:${e.id}:${week}`, [e.id], `Bổ sung hồ sơ để nhận lương: còn thiếu ${e.miss.map((k) => PAYROLL_FIELDS[k]).join(', ')}`, '/hrm', 'payroll')) out.payroll++;
  }
  if (missing.length) await send(`paysum:${week}`, hr, `${missing.length} nhân sự chưa đủ hồ sơ nhận lương (CCCD, MST, tài khoản ngân hàng, sổ BHXH)`, '/hrm/employees?view=payroll', 'payroll');

  if (fresh.length) {
    for (let i = 0; i < fresh.length; i += 100) await batch(fresh.slice(i, i + 100).map((k) => ['INSERT OR IGNORE INTO hr_reminders(key) VALUES (?)', [k]]));
    await run("DELETE FROM hr_reminders WHERE sent_at < datetime('now', '-400 day')");
  }
  return out;
}

export default r;
