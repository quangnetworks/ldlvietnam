# BINGO18 Prediction System: PRD và kế hoạch kỹ thuật

Ngày: 2026-12-01 · Trạng thái: **chờ Quang duyệt** (gate 3 trong CLAUDE.md) · Vị trí: nâng cấp trang Bingo18 trong QUANTUM FULL

## 1. Phạm vi Quang đã xác nhận

| Câu hỏi | Trả lời |
|---|---|
| Nguồn dữ liệu | Cào trang kết quả công khai (web scraping) hoặc nguồn mở |
| Loại kết quả | Tổng 3 số (3 đến 18); Lớn / Nhỏ / Hoà; từng số 1 đến 6; bộ đôi / bộ ba |
| Cách trình bày khi không mô hình nào thắng | Hiện xác suất chuẩn, đồng thời giám sát mô hình liên tục |
| Vị trí | Nâng cấp trang Bingo18 trong Quantum |

## 2. Vấn đề và người dùng

- **Người dùng:** Quang là người chơi thật và là quản trị app. Người xem (viewer) chỉ được đọc.
- **Việc cần làm (JTBD):** "Trước mỗi kỳ 6 phút, tôi muốn biết xác suất thật của từng cửa và biết có mô hình nào đã được *chứng minh* là đoán tốt hơn ngẫu nhiên hay chưa, để không tự lừa mình."
- **Khác biệt so với các trang "soi cầu":** các trang đó hiện số nóng/lạnh nhưng không kiểm chứng. Hệ thống này làm ba việc mà các trang đó không làm:
  - **khoá** dự báo của mọi mô hình *trước* giờ ngừng bán;
  - chấm điểm sau khi có kết quả;
  - công bố công khai mô hình nào thắng hay thua so với xác suất lý thuyết.

## 3. Nguyên tắc trung thực (bắt buộc)

1. Xác suất hiển thị mặc định là **xác suất lý thuyết chính xác** (đếm trên 216 kết cục). Ví dụ:
   - tổng 10 hoặc 11: 27/216;
   - Lớn và Nhỏ: mỗi cửa 81/216 = 37,5 %; Hoà: 54/216 = 25 %;
   - bộ ba bất kỳ: 6/216.
2. Một mô hình chỉ được "lên ngôi" (thay xác suất hiển thị) khi thắng baseline đồng đều **trên dự báo đã khoá trước** đủ ba điều kiện:
   - ít nhất 2.000 kỳ;
   - kiểm định một phía với hiệu chỉnh Benjamini–Hochberg, q < 0,01;
   - giữ được lợi thế ở nửa sau của mẫu.

   Mô hình bị hạ ngay khi kiểm định CUSUM phát hiện suy giảm.
3. Không bao giờ hiển thị "chắc chắn", "bao trúng", "cầu đẹp". Mỗi con số có nguồn (lý thuyết hay mô hình), khoảng tin cậy và dòng "cập nhật lúc …".
4. Kể cả khi phát hiện được độ lệch thật, màn hình vẫn ghi rõ: tỷ lệ trả thưởng khoảng 55 % nên độ lệch nhỏ không biến thành lãi. Phần tính toán chứng minh điều này đã có ở tab Chiến thuật.

## 4. Nguồn dữ liệu (kết quả khảo sát ngày 01/12/2026)

| Nguồn | Tần suất | Ghi chú |
|---|---|---|
| **A. Trang kết quả công khai vietlott.vn** (`/vi/trung-thuong/ket-qua-trung-thuong/winning-number-bingo18`) | Sau mỗi kỳ | Gọi thử từ máy này: HTTP 200, HTML render sẵn, không có captcha hay thử thách chống bot, không có robots.txt. Trang có 6 kỳ gần nhất (ví dụ #0198838 ngày 01/12/2026 ra 1-4-6). Phân tích được ngày, mã kỳ, 3 số và tổng. |
| B. Nguồn mở vietvudanh/vietlott-data (đang dùng) | 2 lần/ngày | Bù lịch sử và đối chiếu chéo. |
| C. Nhập tay (đã có ở Phiên trực tiếp) | Theo người chơi | Dự phòng cuối cùng. |

**Quy tắc thu thập lịch sự, không vượt chặn:**

- Tối đa 2 lần gọi cho mỗi kỳ, vào phút thứ 2 và thứ 5 sau giờ quay (trang vietlott.vn lưu đệm vài phút), tức khoảng 300 lượt gọi/ngày. Lịch quay đã kiểm lại: kỳ quay 06:05 đến 21:53 (159 kỳ/ngày).
- User-Agent ghi đúng tên ứng dụng.
- Không giả trình duyệt, không proxy xoay IP, không giải captcha, không gọi API nội bộ `ajaxpro`.
- Gặp 403, 429, trang thử thách hoặc HTML đổi cấu trúc thì **tự dừng nguồn A trong 1 giờ**, ghi sự kiện sức khoẻ và chuyển sang B và C.

Quang tự chịu trách nhiệm đọc điều khoản sử dụng của Vietlott; nếu điều khoản cấm thì tắt nguồn A bằng một công tắc trong cài đặt.

**Rủi ro:** Cloudflare Worker gọi từ IP trung tâm dữ liệu, nên vietlott.vn có thể trả kết quả khác với khi gọi từ máy cá nhân. Lần deploy đầu sẽ đo việc này qua bảng sức khoẻ nguồn. Nếu bị chặn, phương án là một **bộ thu thập chạy trên máy Windows của Quang**, đẩy dữ liệu lên API bằng token. Phương án này cần quyết định riêng, không làm trong đợt này.

**Trạng thái dữ liệu:**

- Nguồn A là trang của chính nhà phát hành, nên kỳ lấy từ đó ghi `verified` (`data_sources` = vietlott.vn).
- Nguồn B và C ghi `unverified`.
- Nếu hai nguồn cho cùng một mã kỳ nhưng khác số, hệ thống gắn cờ xung đột và không tự ghi đè.

## 5. Chức năng

### 5.1 Bộ dự báo

Với mỗi kỳ sắp tới, mỗi mô hình xuất phân phối trên 216 kết cục. Từ đó suy ra bốn thị trường:

| Thị trường | Lớp | Thước đo |
|---|---|---|
| Tổng 3 số | 16 lớp (3 đến 18) | log-loss, RPS (ranked probability score) |
| Lớn / Nhỏ / Hoà | 3 lớp | log-loss, Brier |
| Từng số 1 đến 6 | P(xuất hiện ≥ 1 lần), P(đúng k lần) | Brier từng số |
| Bộ đôi / bộ ba | P(có cặp trùng), P(bộ ba bất kỳ), P(bộ ba cụ thể) | Brier |

**Mô hình:**

- Lấy từ code hiện có: Đồng đều (baseline), Số nóng, Số lạnh, Bayes Dirichlet, Markov bậc 1, Tổ hợp.
- Thêm mới:
  - **Dirichlet trên 216 kết cục** (bắt cả độ lệch giữa các số, không chỉ từng vị trí);
  - **Trọng số mũ (EWMA)** theo các nửa chu kỳ 50, 200 và 1.000 kỳ.

**Tự cải thiện:**

- Mỗi đêm, chọn lại siêu tham số (cửa sổ, độ mạnh prior) **chỉ trên phần dữ liệu huấn luyện**, rồi đánh giá trên dự báo khoá trước.
- Mọi lần đổi tham số đều ghi nhật ký và tạo phiên bản mô hình mới (`model_version`).

### 5.2 Khoá dự báo và chấm điểm

- Cron chạy mỗi phút. Trước giờ ngừng bán của kỳ kế tiếp, nó tạo **bản ghi dự báo bất biến** cho mọi mô hình gồm mã kỳ, phân phối, phiên bản mô hình, thời điểm tạo và hash. Trigger chặn sửa và xoá các bản ghi này.
- Khi có kết quả, cron chấm điểm và cập nhật bảng xếp hạng luỹ kế.
- Kỳ nào không khoá kịp trước giờ ngừng bán thì **không được chấm**, để không rò rỉ tương lai.

### 5.3 Giám sát RNG và chất lượng dữ liệu

- Các phép kiểm định trên cửa sổ trượt 500 và 5.000 kỳ:
  - chi-square tần suất từng số và theo tổng;
  - runs test (chuỗi Lớn/Nhỏ);
  - tự tương quan bậc 1 đến 5;
  - CUSUM cho từng số.
- Kiểm soát FDR trên toàn bộ họ kiểm định.
- Phát hiện thiếu kỳ, trùng kỳ, xung đột nguồn và độ trễ dữ liệu.

### 5.4 Giao diện: tab mới "Dự báo" trên trang Bingo18

- **Đầu trang:** kỳ kế tiếp, đếm ngược đến giờ ngừng bán, kết luận một dòng (ví dụ "Chưa mô hình nào thắng ngẫu nhiên sau 12.430 kỳ khoá trước: dùng xác suất lý thuyết").
- **Bốn khối thị trường:** mỗi khối có ba cột (lý thuyết · mô hình dẫn đầu kèm khoảng tin cậy · tần suất 500 kỳ gần nhất) và nhãn ai đang được dùng để hiển thị.
- **Bảng xếp hạng mô hình:** log-loss, mức cải thiện so với baseline, q-value, số kỳ đã chấm, trạng thái (thử thách / lên ngôi / bị hạ).
- **Biểu đồ hiệu chỉnh (reliability)** của mô hình dẫn đầu.
- **Sức khoẻ RNG và nguồn dữ liệu:**
  - lần lấy gần nhất, nguồn, độ trễ;
  - số kỳ thiếu;
  - cảnh báo nếu có, kèm nút "Lấy kết quả ngay" (chỉ admin, có giới hạn tần suất).
- **Liên kết với Phiên trực tiếp:**
  - kỳ đã có kết quả tự động thì tự điền vào form ghi kỳ;
  - quy tắc dừng không đổi.

## 6. Ma trận quyền (kiểm tra ở server)

| Hành động | admin | viewer | system (cron) |
|---|---|---|---|
| Xem dự báo, xếp hạng, hiệu chỉnh, sức khoẻ | ✓ | ✓ | |
| Lấy kết quả ngay | ✓ (1 lần/phút) | | |
| Bật/tắt nguồn A, chỉnh ngưỡng lên ngôi | ✓ (ghi audit) | | |
| Xử lý xung đột nguồn (chọn bản đúng) | ✓ (ghi audit) | | |
| Thu thập, khoá dự báo, chấm điểm, tinh chỉnh ban đêm | | | ✓ |
| Sửa hoặc xoá dự báo đã khoá, điểm đã chấm | ✗ | ✗ | ✗ (bị trigger chặn) |

## 7. Tiêu chí chấp nhận

1. Khi nguồn A trả 6 kỳ mới, kỳ mới nhất có trong DB không quá 3 phút sau giờ quay (đo ở bảng sức khoẻ). Nếu bị chặn, hệ thống dừng nguồn A và hiện cảnh báo trong ≤ 1 phút.
2. Trước giờ ngừng bán của mỗi kỳ có ≥ 1 dự báo khoá cho mọi mô hình. Dự báo tạo sau giờ ngừng bán không được chấm (có test).
3. Với dữ liệu sinh ngẫu nhiên đồng đều 20.000 kỳ, không mô hình nào lên ngôi (tỷ lệ báo sai ≤ 1 % qua 100 lần mô phỏng).
4. Với dữ liệu sinh có cài độ lệch (ví dụ số 6 có xác suất 0,20), mô hình phù hợp lên ngôi trong ≤ 5.000 kỳ.
5. Mọi xác suất hiển thị khớp lý thuyết khi chưa có mô hình nào lên ngôi. Tổng mỗi phân phối bằng 1 ± 1e-9.
6. Viewer gọi các API ghi thì nhận 403. API danh sách có phân trang. Dashboard phản hồi < 2 s với 100.000 kỳ.
7. Test và typecheck xanh, sloplint sạch, E2E có luồng tab Dự báo. Kiểm tra ở 375 px không tràn ngang.

## 8. Kế hoạch kỹ thuật (mỗi task có test)

| # | Task | File | Test |
|---|---|---|---|
| 1 | Bộ phân tích HTML nguồn A, phát hiện trang chặn hoặc đổi cấu trúc | `src/worker/services/vietlottBingo.ts` | Fixture HTML thật (6 kỳ), HTML hỏng, HTML 403/thử thách |
| 2 | Migration 0010: nguồn `vietlott.vn`; bảng `bingo18_source_health`, `bingo18_forecasts` (bất biến), `bingo18_forecast_scores`, `bingo18_model_state`; cột `draw_time` cho `bingo18_draws` | `migrations/0010_bingo18_prediction.sql` | Chạy local; trigger chặn UPDATE/DELETE |
| 3 | Engine dự báo: phân phối 216 kết cục → 4 thị trường; mô hình mới (Dirichlet-216, EWMA) | `src/engine/bingoForecast.ts` | Tổng = 1; lý thuyết khớp số đếm chính xác; không rò rỉ tương lai |
| 4 | Chấm điểm và quy tắc lên ngôi/hạ (BH, CUSUM, chia hai nửa) | `src/engine/bingoChampion.ts` | Tiêu chí 3 và 4 (mô phỏng có seed) |
| 5 | Giám sát RNG (runs, tự tương quan, CUSUM, FDR) | `src/engine/bingoRng.ts` | Dữ liệu đồng đều không báo động; dữ liệu cài lệch thì báo |
| 6 | Cron mỗi phút: thu thập → đối chiếu → khoá dự báo → chấm; tinh chỉnh ban đêm | `src/worker/index.ts`, `wrangler.jsonc` (`* * * * *`), `src/worker/services/bingoPipeline.ts` | Test pipeline với fetcher giả: đúng thứ tự, idempotent, tự dừng khi bị chặn |
| 7 | API: `GET /bingo18/forecast`, `/bingo18/forecast/leaderboard`, `/bingo18/health`; `POST /bingo18/fetch-now` (admin); cài đặt nguồn | `src/worker/routes/bingoForecast.ts` | Quyền viewer/admin, phân trang, giới hạn tần suất |
| 8 | UI tab "Dự báo" và tự điền kết quả cho Phiên trực tiếp | `components/BingoForecastTab.tsx`, `pages/Bingo18.tsx`, `BingoLiveTab.tsx` | E2E, ảnh 375 px, sloplint |
| 9 | Tài liệu API, deploy `[deploy]`, đo sức khoẻ nguồn A từ Cloudflare | `docs/API.md` | Kiểm tra bundle và API trực tiếp |

**Thứ tự:** 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9, tất cả trên nhánh `quantum/bingo-prediction`. Deploy chỉ sau khi test, typecheck và E2E xanh.

## 9. Ngoài phạm vi đợt này

- Bộ thu thập chạy trên máy Windows, chỉ làm nếu Cloudflare bị chặn.
- Gọi API nội bộ của Vietlott.
- Tự động đặt cược.
- Bất kỳ tính năng nào khẳng định có lợi thế khi chưa có bằng chứng.
