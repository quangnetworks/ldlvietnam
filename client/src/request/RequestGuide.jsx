export function RequestGuide() {
  const steps = [
    ['Tạo đề xuất', 'Bấm "Tạo đề xuất", chọn loại (nghỉ phép, tạm ứng, thanh toán…), điền biểu mẫu, đính kèm chứng từ và gửi.'],
    ['Duyệt', 'Người duyệt nhận thông báo, vào tab "Đến lượt duyệt" để Chấp thuận, Từ chối hoặc Trả lại (kèm lý do).'],
    ['Trả lại & gửi lại', 'Đề xuất bị trả lại có thể sửa và gửi lại; quy trình duyệt bắt đầu lại từ đầu.'],
    ['SLA', 'Mỗi nhóm có thể đặt thời hạn xử lý; đề xuất quá hạn hiển thị ở tab "Quá hạn".'],
    ['Quy trình xử lý', 'Mỗi nhóm chọn một quy trình: Duyệt đồng thời (tất cả cùng nhận, tất cả đồng ý), Duyệt lần lượt, Chỉ cần một người duyệt, hoặc Luồng duyệt trong khối người duyệt (các khối nối tiếp, mỗi khối "tất cả" hoặc "một người").'],
    ['Quản trị', 'Quản trị viên tạo nhóm đề xuất, dựng biểu mẫu, giới hạn phạm vi sử dụng theo phòng ban; dùng "Công cụ" để cài SLA hàng loạt, thay thế người duyệt, nhập nhóm từ Excel và xuất / nhập thiết lập JSON.'],
  ];
  return (
    <div className="rq-page">
      <div className="rq-head"><h1>Hướng dẫn sử dụng LDL Request</h1></div>
      <div className="guide-grid">{steps.map(([t, d], i) => <div key={t} className="card"><h3>{i + 1}. {t}</h3><p className="muted">{d}</p></div>)}</div>
    </div>
  );
}
