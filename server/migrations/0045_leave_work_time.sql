-- Nhóm "tính là thời gian làm việc" (Đi công tác, Làm việc ngoài văn phòng, Đào tạo): bảng công ghi có công, không tính là nghỉ.
-- Chỉ thêm cột.
ALTER TABLE leave_policies ADD COLUMN work_time INTEGER NOT NULL DEFAULT 0;
