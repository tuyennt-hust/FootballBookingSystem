# Database

Thư mục chứa toàn bộ mã PostgreSQL của FootballBookingSystem.

## Khởi tạo database mới

```powershell
psql -U postgres -d dat_san_bong -v ON_ERROR_STOP=1 -f database/01_schema.sql
psql -U postgres -d dat_san_bong -v ON_ERROR_STOP=1 -f database/02_seed.sql
psql -U postgres -d dat_san_bong -v ON_ERROR_STOP=1 -f database/03_functions.sql
psql -U postgres -d dat_san_bong -v ON_ERROR_STOP=1 -f database/04_triggers.sql
psql -U postgres -d dat_san_bong -v ON_ERROR_STOP=1 -f database/05_views.sql
```

## Vai trò file

| File | Nội dung |
|---|---|
| `01_schema.sql` | Bảng, PK/FK, CHECK, index |
| `02_seed.sql` | Dữ liệu mẫu |
| `03_functions.sql` | Business functions + `pgcrypto` |
| `04_triggers.sql` | Trigger function + trigger |
| `05_views.sql` | View vận hành/báo cáo |
| `06_queries.sql` | 30+ truy vấn minh họa; có thao tác thay đổi dữ liệu |
| `07_big_data.sql` | Sinh dữ liệu lớn và kiểm thử hiệu năng |

Không chạy `06_queries.sql`/`07_big_data.sql` khi chỉ muốn khởi tạo web.

## Migration

Project nâng cấp từ trước Phần 6 chạy một lần:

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
