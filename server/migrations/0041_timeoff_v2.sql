-- LDL Timeoff v2 (PRD 2026-10-29, giai đoạn T1): loại phép, nhóm nghỉ có luật riêng, ca làm, quỹ ngày nghỉ + sổ cái.
-- Đơn nghỉ vẫn là một đề xuất (requests) trong nhóm Request có cấu hình ở leave_policies; dữ liệu cũ giữ nguyên.

CREATE TABLE IF NOT EXISTS leave_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  color TEXT,
  sort INTEGER NOT NULL DEFAULT 0
);
INSERT INTO leave_types(id, name, color, sort) VALUES
  (1, 'Nghỉ phép năm', '#16a34a', 1),
  (2, 'Nghỉ cá nhân', '#2563eb', 2),
  (3, 'Đi công tác', '#7c3aed', 3),
  (4, 'Nghỉ không lương', '#dc2626', 4),
  (5, 'Các loại khác', '#64748b', 5);

-- Quỹ ngày nghỉ: annual_days = số ngày cấp mặc định mỗi năm khi chưa cấp riêng cho nhân sự.
CREATE TABLE IF NOT EXISTS leave_funds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  annual_days REAL NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);
INSERT INTO leave_funds(code, name, annual_days, sort) VALUES ('PN', 'Phép năm', 12, 1), ('NB', 'Nghỉ bù', 0, 2);

-- Ca làm tiêu chuẩn; value = số công của ca (ca sáng 0,5 + ca chiều 0,5 = 1 ngày).
CREATE TABLE IF NOT EXISTS work_shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  value REAL NOT NULL DEFAULT 0.5,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);
INSERT INTO work_shifts(name, start_time, end_time, value, sort) VALUES ('Ca sáng', '08:00', '12:00', 0.5, 1), ('Ca chiều', '13:00', '17:00', 0.5, 2);

-- Cấu hình nghỉ của một nhóm đề xuất (1–1 với request_groups).
--   funds: mã quỹ theo thứ tự trừ, VD ["PN","NB"]; [] = không trừ quỹ
--   limit_balance: 1 = không được nghỉ quá số dư quỹ
--   rule_mode: 'warn' = chỉ cảnh báo khi vi phạm luật, 'block' = chặn gửi
--   min_advance_days: tạo trước tối thiểu N ngày (số âm = cho tạo sau tối đa |N| ngày); NULL = không giới hạn
--   max_days: số ngày tối đa trên một đơn (bỏ qua ngày không có ca); max_per_cycle: số đơn tối đa mỗi chu kỳ tháng
--   confirm: 1 = cần nhân sự xác nhận sau khi duyệt (giai đoạn T2)
CREATE TABLE IF NOT EXISTS leave_policies (
  group_id INTEGER PRIMARY KEY REFERENCES request_groups(id) ON DELETE CASCADE,
  type_id INTEGER REFERENCES leave_types(id) ON DELETE SET NULL,
  code TEXT,
  color TEXT,
  paid INTEGER NOT NULL DEFAULT 1,
  funds TEXT NOT NULL DEFAULT '[]',
  limit_balance INTEGER NOT NULL DEFAULT 0,
  rule_mode TEXT NOT NULL DEFAULT 'warn',
  min_advance_days INTEGER,
  max_days REAL,
  max_per_cycle INTEGER,
  confirm INTEGER NOT NULL DEFAULT 0,
  allow_proxy INTEGER NOT NULL DEFAULT 1
);
INSERT INTO leave_policies(group_id, type_id, code, funds) SELECT id, 1, 'PN', '["PN"]' FROM request_groups WHERE name = 'Đề xuất nghỉ phép';

-- Sổ cái quỹ: 'grant' = cấp đầu năm (có dòng grant thì thay số mặc định của quỹ), 'adjust' = điều chỉnh có lý do.
-- Số đã dùng không ghi vào đây: tính từ các đơn đã duyệt (requests.data.leave_alloc).
CREATE TABLE IF NOT EXISTS leave_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  fund_id INTEGER NOT NULL REFERENCES leave_funds(id) ON DELETE CASCADE,
  year INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'adjust',
  delta REAL NOT NULL,
  note TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_leave_ledger_user ON leave_ledger(user_id, year);
INSERT INTO leave_ledger(user_id, fund_id, year, kind, delta, note)
  SELECT q.user_id, f.id, q.year, 'grant', q.days, 'Chuyển từ quỹ phép cũ' FROM leave_quotas q JOIN leave_funds f ON f.code = 'PN';
