# Database Documentation

PostgreSQL database: `dat_san_bong`.

## Thứ tự khởi tạo

```text
init/01_schema.sql
→ init/01_slots.sql
→ fixtures/02_seed.sql (chỉ demo và hồi quy)
→ init/03_functions.sql
→ init/04_triggers.sql
→ init/05_views.sql
```

Production dùng [quy trình riêng](Deployment.md), không nạp `fixtures/02_seed.sql`. Chỉ chạy `examples/06_queries.sql` và `fixtures/07_big_data.sql` trên các [bản sao demo riêng](../database/README.md) vì hai file này thay đổi dữ liệu.

## 1. Các bảng chính

| Bảng | Vai trò |
|---|---|
| `tai_khoan` | Đăng nhập, vai trò và trạng thái tài khoản |
| `khach_hang` | Hồ sơ khách hàng, quan hệ 1-1 với tài khoản khách |
| `chu_san` | Hồ sơ chủ sân, quan hệ 1-1 với tài khoản chủ sân |
| `khu_vuc` | Khu vực/quận huyện |
| `khung_gio` | Các ca giờ cố định và cờ giờ điểm |
| `dich_vu` | Catalog dịch vụ và đơn giá |
| `san_bong` | Thông tin sân, giá, trạng thái, chủ sân, khu vực, ảnh |
| `dat_san` | Đơn đặt sân theo khách, sân, ngày và khung giờ |
| `thanh_toan` | Hóa đơn 1-1 với đơn đặt sân |
| `chi_tiet_dich_vu` | Mỗi dòng lưu một bộ (ma_dat_san, ma_dich_vu, don_gia) |

`web_session` không nằm trong `init/01_schema.sql`; bảng này do `connect-pg-simple` tự tạo khi web chạy.

## 2. Quan hệ

- `tai_khoan 1 - 0..1 khach_hang`
- `tai_khoan 1 - 0..1 chu_san`
- `chu_san 1 - N san_bong`
- `khu_vuc 1 - N san_bong`
- `san_bong 1 - N dat_san`
- `khach_hang 1 - N dat_san`
- `khung_gio 1 - N dat_san`
- `dat_san 1 - 1 thanh_toan`
- `dat_san N - N dich_vu` qua `chi_tiet_dich_vu`

Xem `diagrams/ERD.png`.

## 3. Business functions

Các function quan trọng trong `init/03_functions.sql`:

### Tài khoản

- `fn_dang_ky_khach_hang`
- `fn_dang_nhap`
- `fn_cap_nhat_sdt_khach_hang`
- `fn_doi_mat_khau_tai_khoan`

### Báo cáo khách hàng

- `fn_lich_su_dat_san`
- `fn_top_10_khach_hang_chi_tieu`
- `fn_phan_loai_khach_hang`

### Sân

- `fn_them_san_bong`
- `fn_xoa_san_bong`

### Booking/payment

- `fn_dat_san_bong`
- `fn_huy_don_dat_san`
- `fn_xac_nhan_don_dat_san`
- `fn_them_dich_vu_cho_don`
- `fn_thanh_toan_hoa_don`

Node.js không tự viết lại các quy tắc tính tiền đã có trong database; service/repository gọi function và đọc kết quả.

## 4. Triggers

`init/04_triggers.sql` chứa 7 trigger:

| Trigger | Thời điểm | Mục đích |
|---|---|---|
| `tg_kiem_tra_trung_lich` | BEFORE INSERT/UPDATE `dat_san` | Chặn hai đơn hoạt động cùng sân/ngày/khung giờ |
| `tg_tinh_tien_san` | BEFORE tạo booking | Tính tiền sân theo giá thường/giờ điểm |
| `tg_tao_hoa_don` | AFTER tạo booking | Tạo hóa đơn tương ứng |
| `tg_tinh_tien_chi_tiet_dich_vu` | BEFORE ghi chi tiết dịch vụ | Tính `thanh_tien = so_luong * don_gia` |
| `tg_cap_nhat_tien_dich_vu` | AFTER thay đổi chi tiết dịch vụ | Đồng bộ tổng dịch vụ/tổng hóa đơn |
| `tg_thoi_diem_dat_san` | BEFORE INSERT/UPDATE `dat_san` | Ghi thời điểm tạo, xác nhận và hủy |
| `tg_thoi_diem_thanh_toan` | BEFORE INSERT/UPDATE `thanh_toan` | Ghi thời điểm thanh toán nội bộ |

Sau [migration 008](Deployment.md#upgrade), bốn cột TIMESTAMPTZ có thể NULL nếu sự kiện chưa xảy ra hay thiếu mốc lịch sử. `clock_timestamp()` ghi theo đồng hồ máy chủ tại thao tác dòng sau khi chờ khóa, cùng giao dịch với trạng thái. Hủy đơn đã xác nhận vẫn giữ mốc xác nhận. Báo cáo theo lịch dùng ngày đá. Báo cáo tiền thu theo khoảng [đầu kỳ, đầu kỳ sau) tại Asia/Ho_Chi_Minh chỉ phân bổ hóa đơn hợp lệ có mốc thanh toán, thống kê riêng các khoản thiếu mốc.

## 5. Views

Các view dùng trực tiếp cho báo cáo và màn hình quản trị:

- `v_doi_soat_hoa_don`
- `v_trang_thai_san_hien_tai`
- `v_lich_dat_san_chi_tiet`
- `v_doanh_thu_theo_san`
- `v_doanh_thu_theo_ngay`
- `v_doanh_thu_theo_ngay_tung_san`
- `v_doanh_thu_theo_thang`
- `v_doanh_thu_theo_khu_vuc`
- `v_khung_gio_duoc_dat_nhieu`
- `v_dich_vu_ban_chay`
- `v_san_it_dat`
- `v_don_chua_thanh_toan`
- `v_don_bi_huy`
- `v_ty_le_huy_san`
- `v_chi_tiet_hoa_don`

## 6. Index

Schema hiện có index phục vụ các truy vấn thường xuyên:

- `dat_san(ma_san)`
- `dat_san(ma_khach_hang)`
- `dat_san(ngay_dat, ma_khung_gio)`
- `san_bong(ma_khu_vuc)`
- `san_bong(loai_san)`
- `thanh_toan(trang_thai_thanh_toan)`

## 7. Transaction và chống race condition

Ngoài trigger kiểm tra trùng lịch, Node.js sử dụng `pg_advisory_xact_lock` trong transaction khi:

- tạo booking theo slot;
- tạo mã booking/sân/khu vực;
- hủy booking;
- thêm/xóa dịch vụ;
- thanh toán hóa đơn.

Mục đích là tránh hai request đồng thời cùng vượt qua kiểm tra trước khi commit.

## 8. Migration

Các migration hiện tại:

- `database/migrations/001_add_pitch_image_url.sql`: bổ sung `san_bong.image_url` cho project nâng cấp từ bản trước Phần 6.
- `database/migrations/002_customer_id_sequence.sql`: bổ sung sequence `seq_khach_hang_id` (`BIGINT`, `MAXVALUE 999999999999999`, `NO CYCLE`), hàm `fn_sync_khach_hang_seq()` và cập nhật `fn_dang_ky_khach_hang` để cấp phát mã `KH<n>` / `TK_KH<n>` nguyên tử, không cắt cụt từ 100 trở lên.
- `database/migrations/003_active_booking_unique_index.sql`: preflight dữ liệu trùng và tạo partial unique index `uq_dat_san_active_slot` trên `dat_san (ma_san, ngay_dat, ma_khung_gio) WHERE trang_thai_dat IS DISTINCT FROM 'Da huy'`. Tự động hủy an toàn (không xóa/sửa dữ liệu) nếu phát hiện slot hoạt động trùng.
- `database/migrations/004_booking_null_occupancy.sql` đồng bộ hàm đặt sân và trigger với index. Trạng thái NULL giữ chỗ. Báo cáo và điều kiện thanh toán vẫn xét trạng thái theo nghiệp vụ.
- `database/migrations/005_payment_service_guards.sql` đồng bộ các điều kiện xác nhận, hủy, thêm dịch vụ và thanh toán.
- `database/migrations/006_pitch_search.sql` thêm hàm chuẩn hóa và bốn cột sinh lưu riêng trên sân và khu vực. Xem [hướng dẫn nâng cấp](Deployment.md#upgrade) trước khi triển khai.
- `database/migrations/007_service_price_history.sql` giữ nguyên số tiền đã ghi và tách chi tiết theo đơn giá.

### Quy tắc hóa đơn từ 007

Giá sân mới từ 0,01 đến 10.000.000 đồng, tối đa hai chữ số thập phân. PostgreSQL tính tiền sân một lần khi đặt, nhân 1,2 cho ca cao điểm rồi làm tròn tới hai chữ số. Đơn hủy có tổng hóa đơn bằng 0.

Chỉ khách sở hữu đơn đã xác nhận và có hóa đơn chưa thanh toán mới được chỉnh dịch vụ hoặc ghi nhận thanh toán nội bộ. Thiếu hóa đơn hoặc trạng thái không rõ cũng chặn hủy trực tuyến. API đơn trả null ở các tổng hóa đơn bị thiếu. Đọc hóa đơn thiếu trả 404. Không suy diễn trạng thái từ số tiền.

Gọi `fn_them_dich_vu_cho_don` với số lượng nguyên 1–20 mỗi lần. Giá lấy từ danh mục dưới khóa FOR SHARE. Cộng dồn cùng giá có thể vượt 20. Giá thay đổi tạo nhóm khác, quay lại giá cũ thì cộng vào nhóm cũ. Mảng selectedServices có thể lặp mã dịch vụ. Dùng cả mã và đơn giá khi hiển thị. Xóa theo mã dịch vụ loại bỏ toàn bộ nhóm giá của dịch vụ trên đơn. Không hỗ trợ xóa một phần hay hoàn tiền. Báo cáo đếm đơn phân biệt và cộng thành tiền từng nhóm.

Các luồng ghi khóa đơn rồi hóa đơn trước khi sửa chi tiết. Không dùng câu lệnh upsert theo khóa cũ. Khi quản trị, tách thao tác sửa danh mục khỏi giao dịch thao tác đơn để tránh đảo thứ tự khóa.
- `npm run db:check` chạy giao dịch chỉ đọc trên public, kiểm tra 10 bảng, cột, khóa, 15 view, 17 chữ ký hàm, 7 trigger cùng hàm tương ứng, index giữ chỗ và cấu hình, mốc sequence. Không tính extension, bảng phiên hay đối tượng phụ. Kiểm tra catalog không chứng minh nội dung hàm đúng, cần chạy regression trên bản sao cô lập.

Sau khi import thủ công hoặc nạp fixture chứa mã `KH<n>` / `TK_KH<n>`, chạy `SELECT fn_sync_khach_hang_seq();` để đẩy sequence lên ít nhất bằng hậu tố số lớn nhất hiện có (không bao giờ tua lui giá trị đã cấp).

Database tạo mới bằng `init/01_schema.sql` → `init/05_views.sql` đã chứa sẵn các đối tượng này.

## 9. Kiểm tra bất biến cuối

```powershell
npm run db:check
```

Để chạy cả sáu bộ SQL trên Docker tạm, xem tests/README.md và chạy từ thư mục gốc:

```powershell
npm run regression -- 17
```
