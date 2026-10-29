-- LDL Timeoff v2 giai đoạn T2: nhân sự xác nhận đơn nghỉ đã duyệt (nhóm bật leave_policies.confirm) và khoá kỳ đã chốt công.
-- Chỉ thêm bảng mới.

CREATE TABLE IF NOT EXISTS leave_confirmations (
  request_id INTEGER PRIMARY KEY REFERENCES requests(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  note TEXT,
  confirmed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Kỳ (tháng YYYY-MM) đã khoá: không tạo, sửa, duyệt hay huỷ đơn nghỉ có ngày nghỉ trong kỳ.
CREATE TABLE IF NOT EXISTS leave_locks (
  month TEXT PRIMARY KEY,
  locked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  locked_at TEXT NOT NULL DEFAULT (datetime('now'))
);
