-- Cảm xúc trên bình luận (Base Request: Thích, Yêu thích, Haha, Trầm trồ, Buồn, Thương thương, Tức giận). Mỗi người một cảm xúc. Chỉ thêm bảng mới.
CREATE TABLE IF NOT EXISTS comment_reactions (
  entity TEXT NOT NULL,
  comment_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (entity, comment_id, user_id)
);
