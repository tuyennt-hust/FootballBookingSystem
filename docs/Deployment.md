# Triển khai FootballBookingSystem

## Chọn đúng môi trường

- **Demo cục bộ** có tài khoản quản trị công khai. Dùng [hướng dẫn demo](../database/README.md) trên máy riêng. Compose chỉ chạy PostgreSQL, phải chọn profile `demo`. Gọi đích danh service `postgres` cũng có thể bật profile. Không dùng Compose, volume hoặc tệp môi trường demo cho production.
- **Hồi quy** dùng Node 24, npm, Git và Docker Linux. Tại thư mục gốc, chạy `npm run regression -- 16` và `npm run regression -- 17`. Thêm `--browser` sau số phiên bản nếu có Chrome. Runner tự cài dependency, tạo PostgreSQL tạm và dùng fixture demo riêng. Không trỏ đến database đang dùng.
- **Production** dùng PostgreSQL riêng. Nếu database đã có bất kỳ dữ liệu nào, xem [nâng cấp](#upgrade). Không chạy seed demo, truy vấn ví dụ hoặc fixture hiệu năng.

## Chuẩn bị production

Dùng Node 24, npm và PostgreSQL 16 hoặc 17. Chạy từ thư mục gốc của bản phát hành tin cậy. Cài `npm ci` và chạy `npm run check` trong môi trường build. `npm run audit` kiểm tra nội bộ, còn `npm audit --omit=dev` kiểm tra dependency production.

Cấp biến môi trường từ kho bí mật của hệ thống. Không dùng cấu hình demo. Không ghi mật khẩu vào lệnh, log hoặc Git.

| Biến | Yêu cầu |
|---|---|
| NODE_ENV | `production` cho cả CLI và máy chủ |
| DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD | Đặt rõ từng giá trị. Dùng kết nối riêng được bảo vệ và tài khoản dành cho ứng dụng |
| SESSION_SECRET | Chuỗi ngẫu nhiên riêng tối thiểu 32 ký tự, giữ ổn định giữa các lần khởi động |
| PORT, SESSION_COOKIE_NAME, SESSION_MAX_AGE_MS | Tùy chọn theo cấu hình dịch vụ |

Ứng dụng đọc thêm `.env` trong thư mục làm việc nếu có. Không để lại tệp môi trường của máy phát triển. Giữ thư mục ảnh sân riêng, có quyền ghi và có bản sao lưu. Không đặt tệp riêng tư trong thư mục phục vụ ảnh.

## Cài mới trên database trống

1. DBA tạo database UTF-8 riêng từ template0 với schema public trống. Dùng role triển khai có quyền tạo đối tượng và cài extension pgcrypto. Không cần chạy web bằng superuser. Cô lập database, không cho tiến trình khác ghi trong lúc cài.
2. Dùng psql với cấu hình kết nối được cấp riêng. psql sử dụng PGHOST, PGPORT, PGDATABASE và PGUSER, không tự đọc biến DB_* của Node. Kiểm tra `\conninfo`, `SELECT current_database(), current_user, current_schema();`, đối chiếu máy chủ và quyền sở hữu với cấu hình Node. Yêu cầu schema mặc định public. Thay `TEN_DB_DA_XAC_NHAN` trong các lệnh bằng đúng tên vừa kiểm tra.
3. Chạy một lần:

```bash
node scripts/provision.js init TEN_DB_DA_XAC_NHAN
```

CLI đối chiếu database và role thực, khóa giao dịch khởi tạo và từ chối nếu đã có bảng, sequence, kiểu hoặc routine trong public hay schema người dùng khác. Thứ tự trong một giao dịch là `init/01_schema.sql`, `init/01_slots.sql`, `init/03_functions.sql`, `init/04_triggers.sql`, `init/05_views.sql`. Không chạy riêng các tệp này trên hệ thống đang hoạt động vì chúng có thể thay thế hàm, trigger và view. Không chạy lại migration 001–004 trên database mới.

Trước khi tạo tài khoản, kiểm tra kết quả lần lượt là 7, 0, 0, 0, 0:

```sql
SELECT (SELECT count(*) FROM khung_gio), (SELECT count(*) FROM tai_khoan),
       (SELECT count(*) FROM san_bong), (SELECT count(*) FROM dat_san),
       (SELECT count(*) FROM thanh_toan);
```

Bảy ca giờ kèm cờ cao điểm là cấu hình vận hành ban đầu. Xác nhận lịch và giá với đơn vị vận hành trước khi mở đặt sân. Không có chủ sân, khu vực, dịch vụ hay giao dịch mẫu.

Nếu CLI từ chối, dừng và kiểm tra máy chủ, quyền, schema và trạng thái cài đặt. Nếu mất kết nối khi commit, kiểm tra dữ liệu trước khi thử lại. Không xóa bảng, reset volume hay bỏ qua kiểm tra để tiếp tục.

## Tạo quản trị viên và đưa sân vào hoạt động

Chỉ người vận hành có quyền ghi database mới được chạy CLI cục bộ. Không có đăng ký quản trị công khai.

```bash
node scripts/provision.js admin TEN_DB_DA_XAC_NHAN
```

Nhập lần lượt tên đăng nhập, mật khẩu và xác nhận. Dữ liệu nhập ở terminal được ẩn. Tên đăng nhập dài 4–50 ký tự ASCII gồm chữ, số, dấu chấm hoặc gạch dưới, chuẩn hóa chữ thường. Dùng mật khẩu ngẫu nhiên riêng từ trình quản lý mật khẩu, ít nhất 16 ký tự và tối đa 72 byte UTF-8. Không truyền tài khoản hoặc mật khẩu qua tham số. Nếu tự động hóa, cấp từng dòng qua stdin riêng từ kho bí mật, không dùng tệp tạm hay lệnh echo có giá trị thật.

CLI dùng bcrypt của ứng dụng, chỉ tạo tài khoản mới. Nếu đã có quản trị viên, kể cả bị khóa, hoặc trùng tên không phân biệt hoa thường, CLI thoát lỗi. Không đổi quyền, mở khóa hay đặt lại mật khẩu người dùng cũ. Khi mất quyền quản trị, dùng quy trình khôi phục đã được phê duyệt.

Để mở đặt sân, quản trị viên tạo khu vực thực. Với mỗi chủ sân đã xác minh, chạy:

```bash
node scripts/provision.js owner TEN_DB_DA_XAC_NHAN
```

Nhập tên đăng nhập, tên hiển thị chủ sân (tối đa 100 ký tự), mật khẩu riêng và xác nhận. CLI ghi tài khoản và hồ sơ chủ sân trong cùng giao dịch. Chủ sân đăng nhập để tạo sân thật, chọn khu vực và giá thuê. Khách hàng tự đăng ký. Danh mục dịch vụ là tùy chọn. Không nhập dữ liệu demo để lấp danh mục trống.

## Sao lưu và phục hồi

Dừng ghi cả database và ảnh. Ghi nhận phiên bản ứng dụng, PostgreSQL, cấu hình database (encoding, locale, quyền, thiết lập riêng), extension và các role sở hữu hoặc nhận quyền. Lưu riêng cấu hình và bản sao thư mục `PITCH_UPLOAD_DIR` (mặc định `public/uploads/pitches`) cùng thời điểm. Bản dump chỉ chứa tham chiếu `san_bong.image_url`. Bảo vệ bản sao như dữ liệu gốc, mã hóa và giới hạn quyền đọc.

Ví dụ dưới đây dùng Bash và công cụ PostgreSQL trong môi trường đã xác minh kết nối. Đặt `PGHOST`, `PGPORT`, `PGUSER` và cơ chế xác thực an toàn trước khi chạy. Thay tên nguồn, dùng đường dẫn mới trong thư mục riêng. Chạy từng khối trong script riêng và kiểm tra mã thoát. Dùng pg_dump cùng major với nguồn.

```bash
set -eu
umask 077
test ! -e source.dump
pg_dump -Fc -T public.web_session -U "$PGUSER" -d source_db -f source.dump
pg_restore -l source.dump
stat -c %s source.dump
sha256sum source.dump
```

Lưu số byte và SHA-256 ở nơi tin cậy. Kiểm tra danh sách có dữ liệu bảng và trạng thái sequence. Nếu bất kỳ lệnh nào lỗi, cách ly tệp chưa hoàn tất. Đọc được danh mục chưa chứng minh có thể phục hồi.

Xác minh lại kết nối tới cụm đích cô lập, phiên bản, dung lượng, mã băm và nguồn gốc bản sao. Dùng pg_restore của đích. Chuẩn bị role tương ứng, quyền tạo đối tượng và gói pgcrypto. Dump một database không tạo role toàn cụm. Ví dụ giả định cùng chủ sở hữu và thiết lập template0 phù hợp. Chọn tên đích chưa tồn tại, cấm ứng dụng kết nối trong lúc nạp.

```bash
set -eu
psql -X -v ON_ERROR_STOP=1 -U "$PGUSER" -d postgres -c 'CREATE DATABASE recovery_test TEMPLATE template0;'
pg_restore -U "$PGUSER" -d recovery_test --exit-on-error --single-transaction source.dump
```

Nếu lỗi, dừng chuyển đổi, giữ nguồn và kiểm tra quyền, extension, phiên bản, dung lượng và nhật ký đã lọc. Database mới có thể vẫn tồn tại. Dùng đích trống mới khi thử lại. Không chạy init, seed hoặc ghi đè nguồn.

1. Đối chiếu schema, chủ sở hữu, quyền, hàm, trigger, view, chỉ mục và ràng buộc. PostgreSQL có thể chuyển ép kiểu cả mảng sang ép từng phần tử trong CHECK. So từng giá trị và kiểu trước khi kết luận tương đương.
2. Đối chiếu từng bảng theo khóa, số dòng, khóa ngoại, tổng hóa đơn và chi tiết, slot trùng và mốc sequence như mục Upgrade. Với bản cũ, hoàn thành migration cần thiết trên bản sao. Cấu hình ứng dụng trỏ đúng đích và chạy `npm run db:check`.
3. Khôi phục ảnh riêng, đối chiếu tên và quyền đọc. Bảng phiên `web_session` được loại khỏi dump, ứng dụng cần quyền tạo lại và người dùng cần đăng nhập lại. Chỉ thử ghi trên bản sao dùng một lần sau đối chiếu. Thử đăng ký, đăng nhập, đặt trùng, xác nhận và thanh toán.
4. Chỉ mở ghi sau nghiệm thu. Nếu chưa phát sinh ghi mới, có thể quay lại nguồn cùng phiên bản ứng dụng và bộ ảnh tương ứng. Nếu đã phát sinh ghi, dừng ghi và đối soát phần chênh trước khi chuyển lại để tránh mất đơn.

Thử nghiệm cục bộ bao gồm 16 → 16, 17 → 17 và 16 → 17. Chưa kiểm chứng hạ phiên bản, khôi phục theo thời điểm, thời gian gián đoạn hoặc mức mất dữ liệu chấp nhận được trên production.

## Upgrade

**Database đã tồn tại:** không dùng init, script tạo mới hoặc seed. Dừng luồng ghi và các worker, sao lưu database, quyền, sequence và ảnh tải lên. Kiểm thử phục hồi trên database riêng trước khi thay đổi. Ghi nhận số bản ghi, tổng hóa đơn và định nghĩa đối tượng. Kiểm tra tài khoản demo, đặc biệt tài khoản đặc quyền, và cô lập dữ liệu không rõ nguồn gốc trước khi mở truy cập.

Kiểm tra từng mục trên bản sao đã phục hồi rồi kiểm tra lại trên đúng đích trong cửa sổ bảo trì. Các câu sau chỉ đọc metadata hoặc số lượng:

```sql
SELECT data_type, character_maximum_length FROM information_schema.columns
WHERE table_schema='public' AND table_name='san_bong' AND column_name='image_url';

SELECT to_regclass('public.seq_khach_hang_id'),
       to_regprocedure('public.fn_sync_khach_hang_seq()'),
       to_regprocedure('public.fn_dang_ky_khach_hang(varchar,varchar,varchar,varchar)');
SELECT data_type, start_value, min_value, max_value, increment_by, cache_size, cycle
FROM pg_sequences WHERE schemaname='public' AND sequencename='seq_khach_hang_id';

SELECT count(*) AS conflicting_slots FROM (
  SELECT ma_san, ngay_dat, ma_khung_gio FROM public.dat_san
  WHERE trang_thai_dat IS DISTINCT FROM 'Da huy'
  GROUP BY ma_san, ngay_dat, ma_khung_gio HAVING count(*) > 1
) AS conflicts;
SELECT indexdef FROM pg_indexes WHERE schemaname='public'
  AND indexname='uq_dat_san_active_slot';
```

Chỉ chạy **từng lệnh cần thiết** theo thứ tự tăng dần. Dừng ngay khi có lỗi. Dùng psql với search_path mặc định đã kiểm tra và quyền DDL của chủ sở hữu.

| Migration | Điều kiện và lệnh | Xác minh, giới hạn chạy lại |
|---|---|---|
| 001 | Có san_bong nhưng thiếu image_url. `psql -X -v ON_ERROR_STOP=1 -f database/migrations/001_add_pitch_image_url.sql` | Kiểm tra varchar(300), số sân và ảnh cũ. IF NOT EXISTS không sửa kiểu sai, chạy lại có thể thay comment. |
| 002 | Có tai_khoan, khach_hang và pgcrypto, cần thay bộ cấp mã cũ hoặc thiếu sequence/hàm đồng bộ. `psql -X -v ON_ERROR_STOP=1 -f database/migrations/002_customer_id_sequence.sql` | Kiểm tra thuộc tính sequence, định nghĩa hai hàm và mã hiện có. Script thay hàm và đồng bộ lại, không tự sửa sequence sai. |
| 003 | Có dat_san, chưa có chỉ mục hợp lệ và không có nhóm trùng. `psql -X -v ON_ERROR_STOP=1 -f database/migrations/003_active_booking_unique_index.sql` | Xác minh unique btree trên ba cột theo thứ tự truy vấn với đúng predicate. Có khóa chặn ghi. Bản tương đương được giữ, chỉ mục sai có thể khiến migration dừng. |
| 004 | Sau 003, nếu còn hàm đặt sân hoặc trigger cũ, chạy `psql -X -v ON_ERROR_STOP=1 -f database/migrations/004_booking_null_occupancy.sql` trước khi mở ghi. | Thay hai hàm trên public, giữ binding trigger và index. Thử trên bản sao với đơn NULL, hủy và đặt lại. |
| 005 | Sau 004, dùng chủ sở hữu bốn hàm hiện hữu trên schema public tin cậy. Chạy `psql -X -v ON_ERROR_STOP=1 -f database/migrations/005_payment_service_guards.sql`. | Thay tại chỗ các hàm xác nhận, hủy, thêm dịch vụ và thanh toán trong một giao dịch. Cài mới đã có các định nghĩa này. |
| 006 | Trước khi chạy mã tìm kiếm mới, dùng chủ sở hữu hai bảng có quyền CREATE trên public tin cậy, UTF8, PostgreSQL 16 hoặc 17. Chạy `psql -X -v ON_ERROR_STOP=1 -f database/migrations/006_pitch_search.sql`. | Cài mới đã có hàm và bốn cột sinh trong 01_schema.sql. Không yêu cầu pg_trgm. |

**Nâng cấp 006.** Sao lưu và thử phục hồi trước. Dừng ứng dụng, dành cửa sổ bảo trì và đủ dung lượng cho việc ghi lại hai bảng cùng chỉ mục và WAL. Lần đầu thêm cột giữ khóa ACCESS EXCLUSIVE. Với role riêng, kiểm tra quyền SELECT trên bốn cột mới và EXECUTE trên `public.fn_pitch_search(text)` cho role đọc và ghi liên quan. Sau khi chạy, dùng `ANALYZE public.san_bong;` và `ANALYZE public.khu_vuc;`, chạy `npm run db:check`, đối chiếu dữ liệu gốc và tìm kiếm trước khi mở lại. Không thay quy tắc hàm hoặc locale mà bỏ qua việc tạo lại cột sinh và đối chiếu kết quả.

Nếu migration lỗi, giao dịch sẽ hủy khi psql đóng kết nối. Nếu cần quay về 005 sau khi đã commit, dừng ứng dụng và chuyển về mã cũ. Sau khi kiểm tra phụ thuộc, trong một giao dịch bỏ `ten_san_search`, `dia_chi_search` khỏi san_bong và `ten_khu_vuc_search`, `quan_huyen_search` khỏi khu_vuc, rồi bỏ hàm `public.fn_pitch_search(text)` nếu do 006 tạo. Không dùng CASCADE. Phục hồi bản sao đã kiểm chứng nếu không thể hoàn tác an toàn.

**Nâng cấp 007 sau 006.** Bản cài mới đã có thay đổi. Dừng ứng dụng và phiên ghi, kiểm tra phụ thuộc vào khóa cũ, chạy bằng chủ sở hữu trên schema public tin cậy. Sao lưu bằng `pg_dump -Fc -f before007.dump "$DB_NAME"` và thử `pg_restore -e -d "$EMPTY_TEST_DB" before007.dump` trên đích trống riêng. Giữ đủ dung lượng cho chỉ mục và WAL. Chạy `psql -X -v ON_ERROR_STOP=1 -d "$DB_NAME" -f database/migrations/007_service_price_history.sql`. Giao dịch giữ ACCESS EXCLUSIVE trên chi_tiet_dich_vu khi thay khóa, chặn cả đọc. Lỗi sẽ hủy giao dịch khi ngắt kết nối. Trước 008 có thể chạy lại 007. Sau 008 không phát lại riêng các migration cũ do chúng thay thế hàm và view.

**Nâng cấp 008 sau 007.** Ứng dụng không tự chạy migration và không lưu sổ phiên bản. Không cần chạy trên bản cài mới từ nguồn hiện tại. Kiểm tra đúng đích bằng `\conninfo`. Dừng lưu lượng và các tác vụ ghi. Sao lưu bằng `pg_dump -Fc -f before008.dump "$DB_NAME"` rồi thử `pg_restore -e -d "$EMPTY_TEST_DB" before008.dump` vào đích trống biệt lập. Bảo vệ tệp sao lưu khỏi truy cập trái phép.

Dùng chủ bảng, hàm và view trong schema public tin cậy. Chạy `psql -X -v ON_ERROR_STOP=1 -d "$DB_NAME" -f database/migrations/008_booking_payment_lifecycle.sql`. Giao dịch lấy ACCESS EXCLUSIVE trên dat_san và thanh_toan, chặn cả đọc và có thể đợi khóa trên các view. Không gán mốc cho dữ liệu cũ. Nếu lỗi, thoát kết nối để rollback, xử lý nguyên nhân rồi chạy lại 008. Nếu cần quay lui sau commit, phục hồi vào đích trống, kiểm tra với mã 007, đối chiếu các thay đổi sau sao lưu trước khi chuyển kết nối. Không xóa cột để quay lui.

Kiểm tra quyền SELECT trên `v_doi_soat_hoa_don` và EXECUTE trên `fn_owner_booking_state` của vai trò ứng dụng, không cấp quyền thay đổi trigger. Xác nhận bốn mốc của các dòng lịch sử vẫn NULL sau lần nâng cấp đầu. Trên bản thử nghiệm, chạy xác nhận, hủy và thanh toán để kiểm tra mốc mới.

Đối chiếu từng dòng chi tiết, tiền sân, tổng dịch vụ, trạng thái và doanh thu với bản sao. Chạy `npm run db:check`, kiểm tra quyền trên hàm, bảng và view, kiểm tra báo cáo và tìm kiếm trước khi mở lại. Đối soát riêng đơn thiếu hóa đơn, trạng thái NULL và chênh lệch số tiền theo chứng từ gốc. Không tạo hóa đơn hay gán giá hiện tại để lấp dữ liệu lịch sử. Không chạy lại 005 riêng sau 007.

Nếu phải quay lại, giữ bản sao trạng thái hiện tại và phục hồi bản trước 007 vào đích riêng, kiểm tra cùng mã cũ. Sau khi phát sinh ghi mới, cần đối soát và bảo toàn các thay đổi trước khi chuyển đích. Khóa cũ không thể biểu diễn nhiều giá cùng dịch vụ. Không tự gộp dòng hoặc hạ cấp mất dữ liệu.

**Kiểm tra 005.** Trước và sau nâng cấp, đối chiếu kết quả truy vấn chỉ đọc dưới đây, số dòng, tổng tiền, chủ sở hữu và quyền thực thi. Dừng ghi và kiểm thử phục hồi như hướng dẫn trên. Không chạy seed trên database đang sử dụng.

```sql
SELECT ds.ma_dat_san, ds.trang_thai_dat, tt.ma_thanh_toan,
       tt.trang_thai_thanh_toan, tt.tong_tien
FROM public.dat_san ds LEFT JOIN public.thanh_toan tt USING (ma_dat_san)
WHERE ds.trang_thai_dat IS NULL OR tt.trang_thai_thanh_toan IS NULL
   OR (tt.trang_thai_thanh_toan = 'Da thanh toan'
       AND ds.trang_thai_dat IS DISTINCT FROM 'Da xac nhan')
ORDER BY ds.ma_dat_san;
```

005 không sửa lịch sử. Lưu kết quả trong phạm vi được phép và giao chủ dữ liệu đối soát từng ngoại lệ với chứng từ. Không tự xác nhận đơn hoặc đảo thanh toán. Trên bản sao, chạy `npm run db:check` và thử thêm dịch vụ, thanh toán trước và sau xác nhận, thanh toán lặp và hủy sau thanh toán. Đối chiếu định nghĩa hàm với `database/init/03_functions.sql`. Chỉ chạy lại 005 sau khi xác minh không có bản sửa mới hơn. Nếu lỗi, giữ ngừng ghi, kiểm tra giao dịch đã rollback. Nếu đã commit và cần quay lại, dùng bản phục hồi đã kiểm thử, đối soát các ghi phát sinh trước khi chuyển lại.

Các hàm thêm dịch vụ và thanh toán yêu cầu đơn đã xác nhận và hóa đơn chưa thanh toán. Trạng thái NULL không đủ điều kiện. Các lời gọi trực tiếp phải kiểm tra chuỗi kết quả. Hàm khóa đơn trước hóa đơn cho tới cuối giao dịch. Quy tắc này không bảo vệ lệnh ghi trực tiếp vào bảng. Giới hạn quyền ghi và rà soát các tác vụ tích hợp trước khi mở lại dịch vụ.

- **002:** nếu sequence đã tồn tại, yêu cầu bigint, start/min/increment/cache đều bằng 1, max 999999999999999 và NO CYCLE. Nếu tên đã bị dùng bởi loại đối tượng khác, cấu hình không khớp, hậu tố KH hoặc TK_KH vượt giới hạn hoặc bộ cấp mã đã cạn, dừng để DBA xử lý. Không tự reset sequence. Sau import hợp lệ, khi ngừng ghi, chạy `SELECT fn_sync_khach_hang_seq();` nếu đã có hàm mới. Kiểm tra mốc cấp phát trên bản sao. Thao tác sequence có thể không được hoàn tác cùng giao dịch.

Sequence phải là đối tượng thường trong public, bền vững, độc lập, không thuộc cột hay extension và không dùng làm DEFAULT. Migration 002 kiểm tra trước khi đồng bộ. Với hệ thống đã chạy 002, dùng `npm run db:check` với quyền SELECT trên sequence và các bảng, không cần chạy lại chỉ để kiểm tra. Nếu sai cấu hình, ngừng cả ghi trực tiếp, sao lưu trạng thái và phụ thuộc, xác định mốc lớn nhất đã cấp kể cả mã đã xóa. DBA thử sửa thuộc tính trên bản sao, không xóa hoặc đặt lại mốc. Nếu không chứng minh được mốc an toàn hoặc hết dung lượng, dừng nâng cấp để lập phương án riêng. Khi chỉ chậm mốc do import, kiểm tra cấu hình trước khi đồng bộ rồi chạy lại validator. Với is_called=false giá trị hiện tại là mã kế tiếp, nếu true thì cộng 1. Không dùng nextval để kiểm tra. Sau lỗi, đối chiếu lại mốc trước khi mở ghi.
- **003:** nếu còn trùng, kể cả trạng thái NULL, dừng để chủ dữ liệu đối soát. Không tự xóa hoặc đổi trạng thái. Không gỡ ràng buộc đang bảo vệ dữ liệu để chạy lại migration.
- Nếu gặp sai lệch, giữ hệ thống ngừng ghi, xác định migration nào đã commit. Khôi phục bản sao đã kiểm thử cùng ảnh và phiên bản ứng dụng tương ứng khi cần. Đối chiếu sequence trước khi mở lại. Không dùng cài mới để phục hồi.
- Giữ tương thích mật khẩu cũ. Kiểm kê bằng số lượng đã được phép, không xuất giá trị. Thực hiện chuyển đổi có kiểm soát hoặc yêu cầu đặt lại trước khi loại bỏ cơ chế tương thích. Không vô hiệu hóa hàng loạt tài khoản cũ.

## Kiểm tra trước khi mở dịch vụ

Dùng role ứng dụng có quyền kết nối, sử dụng schema, thao tác dữ liệu, sequence và hàm cần thiết. Kho phiên tạo web_session khi cần nên phải cấp quyền tạo bảng tương ứng hoặc chuẩn bị riêng. Đảm bảo search_path phân giải đúng bảng public.

```bash
npm run db:check
npm start
```

Nếu kiểm tra thất bại, không mở lưu lượng. Đặt ứng dụng sau một reverse proxy tin cậy kết thúc TLS, ghi đè header chuyển tiếp và chặn truy cập trực tiếp vào cổng Node. Kiểm tra HTTPS, `/api/health`, đăng nhập, quyền quản trị, đăng xuất và các số liệu trước/sau. Khởi động thông thường không chạy SQL khởi tạo.

## Volume Docker demo

Entrypoint PostgreSQL chỉ xử lý các tệp init khi thư mục dữ liệu trống. Khởi động lại với volume cũ không cập nhật mật khẩu database, không chạy migration và không nạp lại seed. Nếu cài demo bị ngắt giữa chừng, xem trạng thái volume trước khi chọn database mới. Không dùng volume cũ làm production. Xem hướng dẫn [làm mới demo](../database/README.md).

## Lưu ảnh sân

Mặc định dùng `public/uploads/pitches`. Có thể đặt `PITCH_UPLOAD_DIR` theo đường dẫn tương đối từ thư mục chạy ứng dụng hoặc đường dẫn tuyệt đối của hệ điều hành, ví dụ `/srv/football/pitches` hoặc `D:\FootballData\pitches`. Bỏ hẳn biến để dùng mặc định. Chỉ dùng thư mục riêng bên ngoài ứng dụng hoặc thư mục con của `public/uploads`. Không dùng thư mục gốc, thư mục cha của dự án, symlink, junction hay đường dẫn ổ đĩa tương đối. Khi đổi nơi lưu, dừng ghi, sao lưu và chuyển ảnh hiện có với nguyên tên trước khi đổi cấu hình.

Khi khởi động, ứng dụng tạo thư mục nếu cần và kiểm tra quyền đọc, ghi, truy cập cùng nội dung. Chỉ chấp nhận tệp ảnh có tên hệ thống và placeholder `.gitkeep`, không dùng hard link. Cấp tài khoản chạy ứng dụng quyền riêng với thư mục và bảo vệ các thư mục cha khỏi thay đổi ngoài ứng dụng. Nếu chạy trong container, mount thư mục dữ liệu bền vững riêng ở đường dẫn đã cấu hình. Compose demo chỉ chạy PostgreSQL. Không để proxy phục vụ trực tiếp thư mục upload. URL vẫn là `/uploads/pitches/<tên ảnh>`.

Giữ ảnh JPG, PNG, WebP dưới 5 MiB. Tên mới được tạo độc quyền. Khi lưu thất bại ứng dụng cố xóa ảnh mới. Chỉ dọn ảnh cũ sau khi lưu thành công. PostgreSQL và hệ thống tệp không có giao dịch chung. Sau khi tiến trình bị dừng đột ngột, mất kết nối khi commit hoặc lỗi dọn tệp, ngừng ghi, sao lưu cả hai, đối chiếu tên tệp với `san_bong.image_url` và nhật ký. Khôi phục ảnh thiếu từ bản sao và cách ly tệp nghi ngờ để xác minh trước khi xóa.
