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

-- Fail inside the invoice trigger, after the booking INSERT has started.
CREATE FUNCTION pg_temp.fail_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Simulated invoice failure' USING ERRCODE = 'P0801';
END $$;
CREATE TRIGGER fail_invoice BEFORE INSERT ON thanh_toan
    FOR EACH ROW WHEN (NEW.ma_dat_san = 'FAILBILL')
    EXECUTE FUNCTION pg_temp.fail_invoice();

DO $$
DECLARE
    quantity integer;
    previous_sales record;
BEGIN
    BEGIN
        PERFORM fn_dat_san_bong('FAILBILL','KH01','S01','KG01',DATE '2099-02-01');
        RAISE EXCEPTION 'Expected invoice trigger failure';
    EXCEPTION WHEN SQLSTATE 'P0801' THEN
        NULL;
    END;
    IF EXISTS (SELECT FROM dat_san WHERE ma_dat_san='FAILBILL')
       OR EXISTS (SELECT FROM thanh_toan WHERE ma_dat_san='FAILBILL') THEN
        RAISE EXCEPTION 'Partial booking after invoice failure';
    END IF;

    INSERT INTO dat_san(ma_dat_san,ngay_dat,trang_thai_dat,ma_san,ma_khach_hang,ma_khung_gio)
    VALUES ('HISTORY','2099-02-01','Da xac nhan','S01','KH01','KG01'),
           ('PEAK','2099-02-01','Da xac nhan','S01','KH01','KG05');
    FOREACH quantity IN ARRAY ARRAY[NULL,-1,0,21] LOOP
        IF fn_them_dich_vu_cho_don('HISTORY','DV01',quantity)
           IS DISTINCT FROM 'So luong dich vu phai tu 1 den 20' THEN
            RAISE EXCEPTION 'Expected rejection for quantity %', quantity;
        END IF;
    END LOOP;
    IF EXISTS (SELECT FROM chi_tiet_dich_vu WHERE ma_dat_san='HISTORY')
       OR NOT EXISTS (SELECT FROM thanh_toan WHERE ma_dat_san='HISTORY'
                      AND tong_tien_san=200000 AND tong_tien_dich_vu=0 AND tong_tien=200000) THEN
        RAISE EXCEPTION 'Invalid quantity mutated standard invoice';
    END IF;

    BEGIN
        UPDATE dich_vu SET don_gia='NaN' WHERE ma_dich_vu='DV01';
        PERFORM fn_them_dich_vu_cho_don('PEAK','DV01',1);
        RAISE EXCEPTION 'Invalid catalog price accepted';
    EXCEPTION WHEN numeric_value_out_of_range THEN
        NULL;
    END;
    PERFORM fn_them_dich_vu_cho_don('PEAK','DV01',4);
    PERFORM fn_them_dich_vu_cho_don('PEAK','DV05',1);
    IF NOT EXISTS (SELECT FROM thanh_toan WHERE ma_dat_san='PEAK'
                   AND tong_tien_san=240000 AND tong_tien_dich_vu=70000 AND tong_tien=310000) THEN
        RAISE EXCEPTION 'Expected peak invoice of 310000';
    END IF;
    PERFORM fn_them_dich_vu_cho_don('PEAK','DV01',2);
    PERFORM fn_them_dich_vu_cho_don('PEAK','DV03',1);
    IF NOT EXISTS (SELECT FROM thanh_toan WHERE ma_dat_san='PEAK'
                   AND tong_tien_dich_vu=110000 AND tong_tien=350000) THEN
        RAISE EXCEPTION 'Expected updated peak invoice of 350000';
    END IF;

    PERFORM fn_them_dich_vu_cho_don('HISTORY','DV01',20);
    UPDATE dich_vu SET don_gia=12000 WHERE ma_dich_vu='DV01';
    PERFORM fn_them_dich_vu_cho_don('HISTORY','DV01',1);
    IF NOT EXISTS (SELECT FROM thanh_toan WHERE ma_dat_san='HISTORY'
                   AND tong_tien_dich_vu=212000 AND tong_tien=412000) THEN
        RAISE EXCEPTION '20 at 10000 plus 1 at 12000 must cost 212000';
    END IF;
    UPDATE dich_vu SET don_gia=8000 WHERE ma_dich_vu='DV01';
    PERFORM fn_them_dich_vu_cho_don('HISTORY','DV01',2);
    UPDATE dich_vu SET don_gia=10000 WHERE ma_dich_vu='DV01';
    PERFORM fn_them_dich_vu_cho_don('HISTORY','DV01',1);
    IF NOT EXISTS (
        SELECT FROM chi_tiet_dich_vu WHERE ma_dat_san='HISTORY' AND ma_dich_vu='DV01'
        HAVING array_agg(don_gia ORDER BY don_gia)=ARRAY[8000,10000,12000]::numeric[]
           AND array_agg(so_luong ORDER BY don_gia)=ARRAY[2,21,1]
           AND bool_and(thanh_tien=don_gia*so_luong)
    ) OR NOT EXISTS (SELECT FROM thanh_toan WHERE ma_dat_san='HISTORY'
                     AND tong_tien_dich_vu=238000 AND tong_tien=438000) THEN
        RAISE EXCEPTION 'Returning to a previous price must preserve other amounts';
    END IF;
    SELECT * INTO STRICT previous_sales FROM v_dich_vu_ban_chay WHERE ma_dich_vu='DV01';
    PERFORM fn_thanh_toan_hoa_don('HISTORY');
    IF NOT EXISTS (SELECT FROM v_dich_vu_ban_chay WHERE ma_dich_vu='DV01'
                   AND so_don_su_dung=previous_sales.so_don_su_dung+1
                   AND tong_so_luong_ban=previous_sales.tong_so_luong_ban+24
                   AND doanh_thu_dich_vu=previous_sales.doanh_thu_dich_vu+238000) THEN
        RAISE EXCEPTION 'Three price lines must contribute one paid booking';
    END IF;
    BEGIN
        DELETE FROM chi_tiet_dich_vu WHERE ma_dat_san='HISTORY';
        RAISE EXCEPTION 'Paid lines were deleted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'Trang thai hoa don khong hop le' THEN RAISE; END IF;
    END;
    IF (SELECT count(*) FROM chi_tiet_dich_vu WHERE ma_dat_san='HISTORY') <> 3 THEN
        RAISE EXCEPTION 'Paid service history was modified';
    END IF;
END $$;

DO $$
DECLARE
    price numeric;
BEGIN
    FOREACH price IN ARRAY ARRAY[NULL,-1,0,0.004,0.005,10000000.01,10000000000] LOOP
        IF fn_them_san_bong('TINY','Tiny','Address','San 5 nguoi',price,'CS01','KV01')
           IS DISTINCT FROM 'Gia thue khong hop le' THEN
            RAISE EXCEPTION 'Expected rejection for pitch price %', price;
        END IF;
    END LOOP;
    PERFORM fn_them_san_bong('TINY','Tiny','Address','San 5 nguoi',0.01,'CS01','KV01');
    INSERT INTO dat_san(ma_dat_san,ngay_dat,trang_thai_dat,ma_san,ma_khach_hang,ma_khung_gio)
    VALUES ('MINPRICE','2099-02-02','Da xac nhan','TINY','KH01','KG05');
    IF NOT EXISTS (SELECT FROM thanh_toan WHERE ma_dat_san='MINPRICE'
                   AND tong_tien_san=0.01 AND tong_tien=0.01) THEN
        RAISE EXCEPTION 'Minimum rounded pitch price must remain positive at peak';
    END IF;
    UPDATE thanh_toan SET tong_tien_san=0, tong_tien=0 WHERE ma_dat_san='MINPRICE';
    IF fn_thanh_toan_hoa_don('MINPRICE') IS DISTINCT FROM 'Tong tien hoa don khong hop le'
       OR NOT EXISTS (SELECT FROM thanh_toan WHERE ma_dat_san='MINPRICE'
                      AND trang_thai_thanh_toan='Chua thanh toan') THEN
        RAISE EXCEPTION 'Zeroed invoice must remain unpaid';
    END IF;
END $$;

ROLLBACK;
