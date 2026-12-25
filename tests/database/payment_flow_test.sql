-- Part 7 integration smoke test. Run via npm run regression only.
\set ON_ERROR_STOP on
BEGIN;
DO $guard$
BEGIN
  IF current_user !~ '^fb_[0-9a-f]{24}$'
     OR current_database() !~ ('^' || current_user || '_s[0-5]$')
     OR current_setting('cluster_name') <> current_user
     OR current_setting('football.suite', true) IS DISTINCT FROM current_database()
  THEN RAISE EXCEPTION 'Disposable regression target required';
  END IF;
END $guard$;

-- Use a confirmed, unpaid booking from the current database when available.
DO $$
DECLARE
    v_booking VARCHAR;
    v_service VARCHAR;
    v_result TEXT;
BEGIN
    SELECT ds.ma_dat_san
    INTO v_booking
    FROM dat_san ds
    JOIN thanh_toan tt ON tt.ma_dat_san = ds.ma_dat_san
    WHERE ds.trang_thai_dat = 'Da xac nhan'
      AND tt.trang_thai_thanh_toan = 'Chua thanh toan'
    ORDER BY ds.ma_dat_san
    LIMIT 1;

    SELECT ma_dich_vu INTO v_service FROM dich_vu ORDER BY ma_dich_vu LIMIT 1;

    IF v_booking IS NULL OR v_service IS NULL THEN
        RAISE EXCEPTION 'Missing payment fixture';
    ELSE
        SELECT fn_them_dich_vu_cho_don(v_booking, v_service, 1) INTO v_result;
        IF v_result <> 'Them dich vu vao don thanh cong' THEN
            RAISE EXCEPTION 'Them dich vu that bai: %', v_result;
        END IF;

        IF NOT EXISTS (
            SELECT 1 FROM thanh_toan tt
            WHERE tt.ma_dat_san = v_booking
              AND tt.tong_tien_dich_vu > 0
              AND tt.tong_tien = tt.tong_tien_san + tt.tong_tien_dich_vu
        ) THEN
            RAISE EXCEPTION 'Trigger tong tien dich vu khong cap nhat dung';
        END IF;

        SELECT fn_thanh_toan_hoa_don(v_booking) INTO v_result;
        IF v_result <> 'Thanh toan hoa don thanh cong' THEN
            RAISE EXCEPTION 'Thanh toan that bai: %', v_result;
        END IF;
    END IF;
END $$;

ROLLBACK;
