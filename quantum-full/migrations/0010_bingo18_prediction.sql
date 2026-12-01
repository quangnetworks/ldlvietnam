-- BINGO18 Prediction System: nguồn chính thức, sức khoẻ nguồn, xung đột, dự báo khoá trước và chấm điểm.

INSERT OR IGNORE INTO data_sources (name, kind, url, notes) VALUES (
  'vietlott.vn (trang kết quả công khai)', 'official',
  'https://vietlott.vn/vi/trung-thuong/ket-qua-trung-thuong/winning-number-bingo18',
  'Bingo18: đọc bảng 6 kỳ gần nhất, tối đa 2 lần mỗi kỳ, tự dừng khi bị chặn; không vượt chặn.'
);

INSERT OR IGNORE INTO app_settings (key, value_json, description) VALUES (
  'bingo18_source_official', '{"enabled":true}',
  'Bật/tắt đọc trang kết quả công khai vietlott.vn cho Bingo18 (tắt nếu điều khoản sử dụng không cho phép).'
);

-- Mỗi lần đọc nguồn (cron hoặc thủ công): giữ 30 ngày, dọn hằng đêm.
CREATE TABLE bingo18_source_health (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  checked_at TEXT NOT NULL,
  source TEXT NOT NULL,
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('cron', 'manual')),
  status TEXT NOT NULL CHECK (status IN ('ok', 'no_new', 'blocked', 'http_error', 'structure_changed', 'network_error')),
  http_status INTEGER,
  rows_read INTEGER NOT NULL DEFAULT 0,
  new_rows INTEGER NOT NULL DEFAULT 0,
  verified_rows INTEGER NOT NULL DEFAULT 0,
  conflicts INTEGER NOT NULL DEFAULT 0,
  latest_code TEXT,
  message TEXT
);
CREATE INDEX idx_bingo18_health_at ON bingo18_source_health(checked_at);

-- Cùng mã kỳ nhưng nguồn chính thức khác số đã lưu: không tự ghi đè, chờ quản trị xử lý.
CREATE TABLE bingo18_conflicts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  draw_code TEXT NOT NULL UNIQUE,
  existing_json TEXT NOT NULL CHECK (json_valid(existing_json)),
  official_json TEXT NOT NULL CHECK (json_valid(official_json)),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  detected_at TEXT NOT NULL,
  resolution TEXT CHECK (resolution IN ('official', 'existing')),
  resolved_at TEXT,
  resolved_by TEXT
);

-- Dự báo khoá TRƯỚC khi kết quả kỳ đích có trong hệ thống. Bất biến.
CREATE TABLE bingo18_forecasts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_code TEXT NOT NULL UNIQUE,
  based_on_code TEXT NOT NULL,
  based_on_count INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  display_model TEXT NOT NULL,
  models_json TEXT NOT NULL CHECK (json_valid(models_json)),
  hash TEXT NOT NULL
);

CREATE TRIGGER bingo18_forecast_no_update BEFORE UPDATE ON bingo18_forecasts
BEGIN
  SELECT RAISE(ABORT, 'bingo18_forecast_immutable');
END;
CREATE TRIGGER bingo18_forecast_no_delete BEFORE DELETE ON bingo18_forecasts
BEGIN
  SELECT RAISE(ABORT, 'bingo18_forecast_immutable');
END;

-- Điểm của từng dự báo sau khi có kết quả (void = không được chấm vì dự báo tạo sau khi kết quả đã vào hệ thống). Bất biến.
CREATE TABLE bingo18_forecast_scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_code TEXT NOT NULL UNIQUE REFERENCES bingo18_forecasts(target_code),
  d1 INTEGER NOT NULL CHECK (d1 BETWEEN 1 AND 6),
  d2 INTEGER NOT NULL CHECK (d2 BETWEEN 1 AND 6),
  d3 INTEGER NOT NULL CHECK (d3 BETWEEN 1 AND 6),
  scored_at TEXT NOT NULL,
  void_reason TEXT,
  scores_json TEXT NOT NULL CHECK (json_valid(scores_json))
);

CREATE TRIGGER bingo18_score_no_update BEFORE UPDATE ON bingo18_forecast_scores
BEGIN
  SELECT RAISE(ABORT, 'bingo18_score_immutable');
END;
CREATE TRIGGER bingo18_score_no_delete BEFORE DELETE ON bingo18_forecast_scores
BEGIN
  SELECT RAISE(ABORT, 'bingo18_score_immutable');
END;

-- Trạng thái tăng dần của pipeline (đặc trưng mô hình, bảng xếp hạng, nhịp đọc nguồn, khoá chạy).
CREATE TABLE bingo18_model_state (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  updated_at TEXT NOT NULL
);
