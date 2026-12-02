# QUANTUM FULL — API v1

Base URL: `/api/v1` · JSON · Lỗi: `{ "error": { "code", "message", "details" } }` · Danh sách: `{ "data": [...], "meta": { page, page_size, total, total_pages } }` (`page` ≥ 1, `page_size` 1–200).

## Xác thực

| Cách | Header | Vai trò |
| --- | --- | --- |
| Cloudflare Access | `Cf-Access-Jwt-Assertion` (do Access tự thêm) | admin nếu email ∈ `ADMIN_EMAILS`, ngược lại viewer |
| API token | `Authorization: Bearer <ADMIN_TOKEN | VIEWER_TOKEN>` | admin / viewer |
| Dev cục bộ | `ALLOW_DEV_AUTH=true` và `APP_ENV≠production` | admin |

Viewer chỉ được gọi `GET`. Mọi `POST/PUT` cần admin. `401` thiếu/sai xác thực · `403` thiếu quyền · `429` vượt giới hạn tốc độ (600 đơn vị/phút/người dùng; endpoint nặng tốn 3–5 đơn vị).

## Hệ thống & cấu hình

| Method | Path | Mô tả |
| --- | --- | --- |
| GET | `/health` | **Public.** Trạng thái API & D1 |
| GET | `/me` | Người dùng hiện tại |
| GET | `/games` | Cấu hình game (pool, số đặc biệt, hạng giải, trạng thái xác minh thể lệ) |
| GET | `/games/:code/probability` | Xác suất chính xác từng hạng (`exact` = phân số), EV |
| PUT | `/admin/games/:id` | Sửa giá vé, hạng giải, trạng thái thể lệ (audit) |
| GET | `/settings` | Thiết lập (ngân sách/kỳ, hạn mức tháng/năm…) |
| PUT | `/admin/settings` | Sửa hạn mức (ràng buộc kỳ ≤ tháng ≤ năm; audit) |
| GET | `/dashboard?game=` | Dữ liệu tổng quan |

## Data Center

| Method | Path | Mô tả |
| --- | --- | --- |
| GET | `/draws?game=&status=&from=&to=&q=&import_job_id=&page=&page_size=` | Danh sách kỳ quay (+ `meta.statusCounts`) |
| GET | `/draws/:id` | Chi tiết |
| POST | `/admin/draws/import` | `{ game, format: "csv"|"json", content, data_source_id, source_url?, retrieved_at? }` → import job: inserted / duplicates / conflicts / invalid + lỗi từng dòng. Tối đa 5.000 dòng |
| POST | `/admin/draws` | Nhập tay một kỳ `{ game, draw_code, draw_date, draw_time?, main[], special? }` |
| POST | `/admin/draws/:id/verify` | `{ status: verified|rejected|unverified, note? }` (bỏ xác minh cần lý do) |
| POST | `/admin/draws/verify-batch` | `{ ids[≤500], note? }` |
| POST | `/admin/draws/:id/correct` | Điều chỉnh có kiểm soát `{ main[], special?, draw_date?, draw_time?, reason(≥10) }` |
| POST | `/admin/draws/:id/time` | Điền giờ quay còn trống `{ draw_time }` (phải thuộc lịch quay; chỉ khi đang trống; được phép cả với kỳ đã xác minh theo migration 0008). Đồng bộ cũng tự điền khi suy ra được từ mã kỳ |
| GET | `/import-jobs?game=` | Lịch sử nhập (payload hash, nguồn, lỗi) |
| GET | `/sync/status` | Trạng thái đồng bộ tự động (nguồn, lịch, lần chạy cuối, các lần nhập + số kỳ chưa xác minh) |
| POST | `/admin/sync` | Đồng bộ ngay `{ games?: string[] }` |
| POST | `/admin/import-jobs/:id/verify` | Xác minh toàn bộ kỳ chưa xác minh của một lần nhập `{ note(≥10) }` |
| GET | `/data-sources` · POST `/admin/data-sources` | Nguồn dữ liệu `{ name, kind: official|third_party|manual, url? }` |

Quy tắc: không nhận ngày quay tương lai; kỳ trùng nội dung ⇒ `duplicates`; kỳ đã có nhưng khác nội dung ⇒ `conflicts`, **không ghi đè**.

## Thống kê (query chung: `game`, `include_unverified`, `from`, `to`, `last`)

| GET | Mô tả |
| --- | --- |
| `/statistics/frequency` | Tần suất, z-score, χ² hiệu chỉnh, phương sai, số đặc biệt, cửa sổ 30/60/100 |
| `/statistics/distribution` | Chẵn/lẻ, thấp/cao (so siêu bội), tổng (phân phối chính xác), liên tiếp, khoảng cách |
| `/statistics/pairs?top=` · `/statistics/triplets?top=` | Cặp/bộ ba với p Poisson và q (FDR) |
| `/statistics/summary` | Cỡ mẫu & mức tin cậy |
| `/predictability?game=&include_unverified=&warmup=&window=` | Phán quyết khả năng dự đoán (`insufficient` · `random` · `anomaly` · `exploitable`): 6 kiểm định ngẫu nhiên + backtest walk-forward các chiến lược nóng/lạnh/lặp/gan, hiệu chỉnh Benjamini–Hochberg. Cần ≥ 200 kỳ |

## Sinh số & danh mục

| Method | Path | Mô tả |
| --- | --- | --- |
| GET | `/generator/strategies` | Danh sách chiến lược & phiên bản |
| POST | `/generator/generate` | `{ game, strategy, budget, ticket_count(≤200), target_draw_date?, seed?, include_unverified?, params? }` → vé, chi phí, xác suất, độ phủ, giải thích, phiên bản, mốc dữ liệu, trạng thái kiểm định. Lưu bất biến |
| PUT · DELETE | `/admin/split-draw` | Xác nhận / xoá kỳ **Chia giải Độc đắc**: `{ game, date, time, jackpot, reference_winners?: {first,second,third,fourth,fifth}, tickets_override?, sales_growth (mặc định 0,3), shares? }`. Số lần dự thưởng ước lượng MLE Poisson từ số vé trúng từng hạng của kỳ tham chiếu. `GET /decision/today` trả thêm `split` (kỳ vọng ước tính / thận trọng, điểm hoà vốn) và hỗ trợ `mode=split_only` |
| POST | `/portfolio/odds` | `{ game, tickets: [{ main, special }] (1–50) }` → xác suất CHÍNH XÁC của cả danh mục trong một kỳ (liệt kê mọi kết quả khi C(N,K) ≤ 600.000, ngược lại Monte Carlo có seed): P(≥1 vé trúng) so với chọn độc lập, P(hoàn vốn), kỳ vọng, phân phối. Tính toán thuần, không ghi dữ liệu (quyền admin như mọi POST) |
| POST | `/portfolio/optimize` | Như trên với chiến lược `portfolio_optimized` (`params.maxOverlap`, `avoidPopular`, `candidates`) |
| GET | `/recommendations` · `/recommendations/:id` | Lịch sử sinh số |
| POST | `/portfolios/manual` | Nhập danh mục bằng tay `{ game, name, mode, target_draw_date, target_draw_time?, tickets: [{ main, special }] (1 đến 200), notes? }`. Game nhiều kỳ/ngày bắt buộc giờ quay. Mô phỏng không được nhắm kỳ đã quay; vé thật nhập sau giờ quay được ghi chú "Nhập sau giờ quay" |
| PUT | `/portfolios/:id` | Sửa `{ name?, target_draw_date?, target_draw_time?, notes?, tickets? }`: nháp sửa được vé; đã mua chỉ sửa tên, ghi chú, ngày và giờ quay; đã chấm hoặc đã huỷ thì không sửa được (409). Đổi kỳ mục tiêu bỏ liên kết kỳ cũ |
| POST | `/portfolios` | Lưu danh mục từ bản ghi `{ recommendation_id, name, mode: simulated|real, target_draw_date, target_draw_time? }` |
| GET | `/portfolios` · `/portfolios/:id` | Danh mục, vé, kết quả chấm |
| POST | `/portfolios/:id/purchase` | Ghi nhận **đã tự mua** (chỉ `real`, kiểm hạn mức kỳ/tháng/năm) |
| POST | `/portfolios/:id/cancel` · `/portfolios/:id/evaluate` | Huỷ nháp / chấm với kết quả ĐÃ XÁC MINH |
| POST | `/tracking/evaluate` | Chấm mọi danh mục đến hạn |

Ngân sách: `ticket_count × giá vé ≤ budget ≤ …` và `≤ budget_per_draw` (422 `budget_violation`). Ngày mục tiêu đã qua ⇒ 422.

## Xổ số kiến thiết 3 miền (`region` = `mb` | `mt` | `mn`)

| Method | Path | Mô tả |
| --- | --- | --- |
| GET | `/xskt/summary` | Số kỳ, đài, lịch quay theo thứ (suy ra từ 120 ngày gần nhất), trạng thái đồng bộ |
| GET | `/xskt/draws?region=&station=&date=&page=&page_size=` | Kết quả quay theo đài, nhóm theo giải |
| GET | `/xskt/audit?region=` | Kiểm định ngẫu nhiên miền + từng đài (BH), quy tắc quay cấu trúc; lưu đệm theo fingerprint dữ liệu |
| GET | `/xskt/models?region=&station=&window=` | Nóng / Lạnh / Bayes / Markov / Tổ hợp chấm walk-forward (log-loss so với ln 10, vé gợi ý so với kỳ vọng) |
| GET | `/xskt/value` | Kỳ vọng & xác suất chính xác từng giải 3 miền; so sánh với Vietlott (kỳ thường, kỳ Chia giải) |
| POST | `/admin/xskt/sync` | `{ regions? }` — đồng bộ nguồn mở (lần đầu nhập dần ≤ 3.000 kỳ/lần; sau đó chỉ tải phần đuôi bằng HTTP Range). Cron mỗi giờ cũng chạy |

## Bingo18

| Method | Path | Mô tả |
| --- | --- | --- |
| GET | `/bingo18/live` | Phiên trực tiếp đang mở (hoặc phiên gần nhất trong ngày), phương án chốt cho kỳ kế tiếp (CHƠI mức gốc hoặc DỪNG kèm lý do), lịch quay (kỳ kế tiếp, số giây đến lúc ngừng bán), các kỳ đã ghi |
| POST | `/bingo18/live/start` | `{ bet, base_units, budget?, take_profit?, max_minutes? }`; một phiên mở tại một thời điểm; lỗ tối đa mặc định = hạn mức Bingo18/ngày |
| POST | `/bingo18/live/:id/round` | `{ draw_at: "HH:MM", played, stake?, result?: [a,b,c] \| prize? }`; tự tính thưởng từ 3 số, ghi sổ quỹ thực tế ngay; mỗi kỳ ghi một lần, không sửa/xoá |
| POST | `/bingo18/live/:id/close` | `{ reason? }` kết thúc phiên |
| GET | `/bingo18/forecast` | Dự báo đã khoá cho kỳ kế tiếp (mã kỳ lớn nhất + 1), 4 thị trường (lý thuyết, đang hiển thị, mô hình dẫn đầu, tần suất 500 kỳ), bảng xếp hạng (điểm ln(p mô hình/p lý thuyết), bằng chứng ln E, tiến độ tới ngưỡng), hiệu chỉnh, trạng thái nguồn |
| GET | `/bingo18/forecast/rng` | Giám sát RNG trên 500 và 5.000 kỳ (chi-square, runs, tự tương quan, CUSUM; q-value FDR) và số mã kỳ thiếu |
| GET | `/bingo18/forecast/history` | Dự báo đã khoá kèm kết quả và điểm (phân trang) |
| GET | `/bingo18/source-health` | Nhật ký đọc nguồn vietlott.vn (phân trang) và xung đột đang mở |
| POST | `/bingo18/ingest` | **Chỉ token bộ thu** (SHA-256 khai báo ở `BINGO_INGEST_TOKEN_SHA256`; token quản trị/người xem bị từ chối, token bộ thu không dùng được ở API khác). `{ http_status, html, error?, fetched_at? }`: trang kết quả vietlott.vn do bộ thu Windows (`scripts/bingo-collector.mjs`) đọc; máy chủ tự phân tích, ghi nhật ký nguồn, chấm và khoá dự báo; trả `fresh`, `pause` |
| GET | `/bingo18/ingest/pending` | **Chỉ token bộ thu**: có yêu cầu "Lấy kết quả ngay" đang chờ không (bộ thu hỏi mỗi 10 giây); đồng thời là nhịp tim của bộ thu |
| POST | `/bingo18/fetch-now` | Quản trị: nút "Lấy kết quả ngay". Mặc định (máy chủ không tự đọc vietlott.vn) trả 202 và xếp yêu cầu cho bộ thu Windows; gộp các lần bấm khi yêu cầu trước còn chờ (2 phút). Nếu bật `cloud`: chạy pipeline ngay, giãn cách ≥ 60 giây (429) |
| GET | `/bingo18/fetch-status` | Trạng thái yêu cầu (đang chờ / xong kèm kết quả), bộ thu có đang hoạt động không (hỏi máy chủ trong 45 giây gần nhất), kỳ mới nhất kèm giờ quay |
| PUT | `/bingo18/source-settings` | Quản trị: `{ enabled, cloud? }` bật/tắt nguồn vietlott.vn; `cloud` = máy chủ tự đọc (mặc định tắt vì vietlott.vn từ chối Cloudflare) (ghi audit) |
| POST | `/bingo18/conflicts/:code/resolve` | Quản trị: `{ keep: "official" | "existing" }` xử lý kỳ khác số giữa vietlott.vn và dữ liệu đã lưu |
| GET | `/bingo18/strategy?bet_type=&bet_value=&base_units=&budget=&take_profit=&rounds=&sessions=&seed=` | Chiến thuật kiểm soát lỗ: chứng minh không tổ hợp cược nào lãi chắc chắn (cận trên = kỳ vọng cửa tốt nhất, cận dưới = tổ hợp phòng thủ tốt nhất trên 216 kết quả) và so sánh cược đều / gấp thếp / Paroli với cùng quy tắc dừng (lỗ tối đa = ngân sách, mặc định hạn mức Bingo18/ngày). Chỉ tính toán |
| GET | `/bingo18/rules` | Cơ cấu giải, xác suất chính xác, kỳ vọng & hoàn trả từng cách chơi |
| GET | `/bingo18/draws?date=&status=` | Kết quả (phân trang) |
| GET | `/bingo18/statistics?last=&include_unverified=` | Kiểm định ngẫu nhiên |
| POST | `/bingo18/simulate` | `{ bets:[{bet:{type,value?},stakeUnits}], drawsPerSession, sessions, stopLoss?, seed? }` |
| GET | `/bingo18/decision` | Kế hoạch hôm nay theo hạn mức & lịch quay |
| POST | `/bingo18/ledger` | Ghi nhận chi tiêu/thưởng thực tế `{ stake (bội số 10.000), prize, entry_date? }` (kiểm hạn mức) |

## Mô hình, backtest, vốn, kiểm toán

| Method | Path | Mô tả |
| --- | --- | --- |
| GET | `/models?game=` | Phiên bản thuật toán + trạng thái kiểm định |
| GET | `/models/runs` · `/models/runs/:id` | Lịch sử chạy (tham số, seed, mốc dữ liệu, dataset hash) |
| POST | `/models/run` | `{ game, model: statistics|bayesian_analysis|markov|monte_carlo|ml_research|behavior, seed?, params }` |
| POST | `/backtests/run` | `{ game, strategies[], tickets_per_draw, min_history, max_draws?, seed?, include_unverified?, params }` → chạy đoạn đầu |
| POST | `/backtests/:id/continue` | Chạy đoạn tiếp theo (≈3.000 lần sinh vé/request) tới khi `completed` |
| GET | `/backtests` · `/backtests/:id` | Danh sách / tổng hợp (baseline, KTC, Bonferroni, calibration, cửa sổ thời gian) |
| GET | `/capital/summary?mode=real|simulated` | Đầu tư, thưởng, ròng, ROI, chi phí/kỳ, hạn mức & còn lại |
| GET | `/capital/ledger` · POST `/capital/ledger` | Sổ quỹ bất biến; bút toán thủ công `prize|adjustment` (ghi chú bắt buộc) |
| GET | `/audit?action=&entity_type=&actor=` | **Admin.** Nhật ký kiểm toán trước/sau |

Giới hạn tính toán: Monte Carlo ≤ 2.000.000 (vé × kỳ)/request; ML ≤ 600 kỳ gần nhất; backtest chạy theo đoạn.
