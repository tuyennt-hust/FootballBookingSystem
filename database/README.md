# Database

Thư mục chứa toàn bộ mã PostgreSQL của FootballBookingSystem.

## Khởi tạo demo cục bộ

**Production:** dùng [quy trình riêng](../docs/Deployment.md). Demo tạo tài khoản quản trị có thông tin đăng nhập công khai. Chỉ dùng trên máy phát triển riêng.

Chọn một cách khởi tạo từ thư mục gốc:

- Compose: tạo cấu hình từ `.env.example` nếu chưa có, đặt DB_PASSWORD và SESSION_SECRET riêng, chạy `docker compose --profile demo up -d`. Cổng mặc định 5432 chỉ mở trên loopback. Nếu đổi DEMO_PG_PORT, đổi DB_PORT tương ứng.
- Thủ công: tạo database trống mới trên PostgreSQL cục bộ. Kiểm tra host, cổng và database bằng `\conninfo` trong psql. Chạy lần lượt các lệnh dưới đây và dừng ngay nếu có lỗi.

```powershell
psql -U postgres -d dat_san_bong -v ON_ERROR_STOP=1 -f database/01_schema.sql
psql -U postgres -d dat_san_bong -v ON_ERROR_STOP=1 -f database/01_slots.sql
psql -U postgres -d dat_san_bong -v ON_ERROR_STOP=1 -f database/fixtures/02_seed.sql
psql -U postgres -d dat_san_bong -v ON_ERROR_STOP=1 -f database/03_functions.sql
psql -U postgres -d dat_san_bong -v ON_ERROR_STOP=1 -f database/04_triggers.sql
psql -U postgres -d dat_san_bong -v ON_ERROR_STOP=1 -f database/05_views.sql
```

Sau khi khởi tạo, đối chiếu cấu hình Node rồi chạy `npm run db:check` và `npm run dev`. Muốn làm mới demo, dừng project bằng `docker compose --profile demo down`, chọn tên project chưa dùng với `docker compose -p football_demo_new --profile demo up -d` hoặc tạo database trống mới nếu dùng psql. Giữ cùng tùy chọn -p khi thao tác tiếp. Không xóa volume cũ hoặc chạy lại seed.

## Vai trò file

| File | Nội dung |
|---|---|
| `01_schema.sql` | Bảng, PK/FK, CHECK, index |
| `01_slots.sql` | Bảy ca giờ và cờ giờ cao điểm cho mọi cài đặt mới |
| `fixtures/02_seed.sql` | Tạo tài khoản và giao dịch mẫu sau 7 khung giờ, trước khi cài hàm và trigger |
| `03_functions.sql` | Business functions + `pgcrypto` |
| `04_triggers.sql` | Trigger function + trigger |
| `05_views.sql` | View vận hành/báo cáo |
| `examples/06_queries.sql` | Minh họa truy vấn, thêm, sửa, xóa dữ liệu và xóa rồi tạo lại view `v_doanh_thu_theo_ngay_tung_san` |
| `fixtures/07_big_data.sql` | Kiểm thử hiệu năng, tạo index nếu thiếu, xóa và cập nhật dữ liệu, nâng tổng số sân lên 100 và thêm 5.000 đơn |

Compose chỉ gắn từng file cần thiết. File `fixtures/02_seed.sql` được gắn với tên `02_seed.sql` trong container để chạy giữa `01_slots.sql` và `03_functions.sql` trên volume mới. Volume đã khởi tạo không chạy lại các file này.

Chỉ chạy 06 và 07 bằng psql trên **hai bản sao demo riêng có thể bỏ**, sau khi hoàn tất sáu bước trên đến `05_views.sql`. Kiểm tra đích bằng `\conninfo` và bật `ON_ERROR_STOP`. Không dùng lại dữ liệu sau khi chạy để đối chiếu bản cài mới. Không nạp cả thư mục fixtures vào Docker. Production dùng quy trình riêng, không chạy 02, 06 hay 07.

## Migration

Chỉ áp dụng migration cần thiết sau khi sao lưu và đọc [quy trình nâng cấp](../docs/Deployment.md#upgrade). Các lệnh dưới minh họa trên bản sao cục bộ. Dừng nếu sequence không tương thích hoặc có lịch trùng.

Chỉ khi chưa có cột ảnh sân:

```powershell
psql -U postgres -d dat_san_bong -v ON_ERROR_STOP=1 -f database/migrations/001_add_pitch_image_url.sql
```

Nâng cấp cấp phát mã khách hàng/tài khoản sang sequence nguyên tử (`A2`, nên tạm dừng lưu lượng đăng ký khi chạy lần đầu trên DB đang hoạt động):

```powershell
psql -U postgres -d dat_san_bong -v ON_ERROR_STOP=1 -f database/migrations/002_customer_id_sequence.sql
```

Sau khi import thủ công hoặc nạp fixture có mã `KH<n>` / `TK_KH<n>`, đồng bộ sequence (không bao giờ tua lui):

```sql
SELECT fn_sync_khach_hang_seq();
```

Nâng cấp ràng buộc duy nhất cho slot đặt sân đang hoạt động (`A3`, kiểm tra trùng trước khi tạo index và dừng an toàn nếu có xung đột):

```powershell
psql -U postgres -d dat_san_bong -v ON_ERROR_STOP=1 -f database/migrations/003_active_booking_unique_index.sql
```

Sau 003, cập nhật hàm kiểm tra trùng cho database cũ bằng `psql -X -v ON_ERROR_STOP=1 -f database/migrations/004_booking_null_occupancy.sql` trên đúng kết nối đã xác minh. Chỉ đơn `Da huy` giải phóng chỗ. Trước khi đồng bộ sequence hoặc nâng cấp, xem điều kiện dừng ghi, kiểm tra và phục hồi trong [Deployment](../docs/Deployment.md).

Database tạo mới bằng `01_schema.sql` và `03_functions.sql` đã có `image_url`, `seq_khach_hang_id`, `fn_sync_khach_hang_seq()` và `uq_dat_san_active_slot` sẵn.

## Final integrity check

```powershell
npm run db:check
```

Để chạy cả sáu bộ SQL trên Docker tạm, xem tests/README.md và chạy từ thư mục gốc:

```powershell
npm run regression -- 17
```

Xem mô tả đầy đủ tại `docs/Database.md` và `diagrams/ERD.png`.
