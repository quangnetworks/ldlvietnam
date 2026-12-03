-- LDL Request kiểu Base Request (R1/R2): liên kết đề xuất liên quan, công việc giao từ đề xuất (Wework), khoá thảo luận.
-- Chỉ thêm bảng / cột mới.

CREATE TABLE IF NOT EXISTS request_links (
  request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  linked_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (request_id, linked_id)
);

CREATE TABLE IF NOT EXISTS request_tasks (
  request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (request_id, task_id)
);

ALTER TABLE requests ADD COLUMN comments_locked INTEGER NOT NULL DEFAULT 0;
