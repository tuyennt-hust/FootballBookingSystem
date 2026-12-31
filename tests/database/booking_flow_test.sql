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

-- Integration tests for actual deployed booking functions and triggers
-- (03_functions.sql + 04_triggers.sql). Does NOT redefine functions or triggers.
-- Runs inside BEGIN ... ROLLBACK on a disposable regression database.

DO $$
DECLARE
    v_res TEXT;
    v_price NUMERIC(12,2);
    v_expected_price NUMERIC(12,2);
    v_before_svc NUMERIC(12,2);
    v_after_add_svc NUMERIC(12,2);
    v_after_del_svc NUMERIC(12,2);
    v_dv01_price NUMERIC(12,2);
BEGIN
    SELECT gia_thue INTO v_expected_price FROM san_bong WHERE ma_san = 'S01';
    SELECT don_gia INTO v_dv01_price FROM dich_vu WHERE ma_dich_vu = 'DV01';

    -- 1. Create booking via actual fn_dat_san_bong and verify tg_tinh_tien_san + tg_tao_hoa_don
    SELECT fn_dat_san_bong('DS999', 'KH01', 'S01', 'KG03', '2026-06-15') INTO v_res;
    IF v_res <> 'Dat san thanh cong' THEN
        RAISE EXCEPTION 'Expected Dat san thanh cong for DS999, got %', v_res;
    END IF;

    SELECT tien_san INTO v_price FROM dat_san WHERE ma_dat_san = 'DS999';
    IF v_price <> v_expected_price THEN
        RAISE EXCEPTION 'tg_tinh_tien_san mismatch for DS999: got %, expected %', v_price, v_expected_price;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM thanh_toan
        WHERE ma_dat_san = 'DS999'
          AND ma_thanh_toan = 'TT_DS999'
          AND tong_tien_san = v_expected_price
          AND tong_tien_dich_vu = 0
          AND tong_tien = v_expected_price
          AND trang_thai_thanh_toan = 'Chua thanh toan'
    ) THEN
        RAISE EXCEPTION 'tg_tao_hoa_don did not create expected invoice TT_DS999';
    END IF;

    -- 2. Duplicate active slot must be rejected
    SELECT fn_dat_san_bong('DS999_DUP', 'KH02', 'S01', 'KG03', '2026-06-15') INTO v_res;
    IF v_res <> 'San da duoc dat trong khung gio nay' THEN
        RAISE EXCEPTION 'Expected duplicate slot rejection, got %', v_res;
    END IF;

    -- 3. Paid booking DS011 must NOT be cancellable by actual fn_huy_don_dat_san
    SELECT fn_huy_don_dat_san('DS011') INTO v_res;
    IF v_res <> 'Don da thanh toan, khong the huy' THEN
        RAISE EXCEPTION 'Expected paid cancellation rejection for DS011, got %', v_res;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM dat_san ds JOIN thanh_toan tt USING (ma_dat_san)
        WHERE ds.ma_dat_san = 'DS011'
          AND ds.trang_thai_dat = 'Da xac nhan'
          AND tt.trang_thai_thanh_toan = 'Da thanh toan'
    ) THEN
        RAISE EXCEPTION 'Paid booking DS011 was modified despite rejection';
    END IF;

    -- 4. Unpaid booking DS999 can be cancelled and slot can be rebooked
    SELECT fn_huy_don_dat_san('DS999') INTO v_res;
    IF v_res <> 'Huy don dat san thanh cong' THEN
        RAISE EXCEPTION 'Expected cancel success for DS999, got %', v_res;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM dat_san ds JOIN thanh_toan tt USING (ma_dat_san)
        WHERE ds.ma_dat_san = 'DS999'
          AND ds.trang_thai_dat = 'Da huy'
          AND tt.tong_tien = 0
          AND tt.trang_thai_thanh_toan = 'Chua thanh toan'
    ) THEN
        RAISE EXCEPTION 'Cancelled booking DS999 or invoice not updated correctly';
    END IF;

    SELECT fn_dat_san_bong('DS999_REBOOK', 'KH02', 'S01', 'KG03', '2026-06-15') INTO v_res;
    IF v_res <> 'Dat san thanh cong' THEN
        RAISE EXCEPTION 'Expected rebook success after cancellation, got %', v_res;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM dat_san
        WHERE ma_dat_san = 'DS999_REBOOK'
          AND trang_thai_dat = 'Cho xac nhan'
          AND ma_san = 'S01' AND ma_khung_gio = 'KG03' AND ngay_dat = DATE '2026-06-15'
    ) THEN
        RAISE EXCEPTION 'Rebooked row DS999_REBOOK missing or unexpected state';
    END IF;

    -- 5. Historic pending rows cannot be confirmed after the start.
    UPDATE dat_san SET ngay_dat = DATE '2000-06-25' WHERE ma_dat_san = 'DS013';
    SELECT fn_xac_nhan_don_dat_san('DS013') INTO v_res;
    IF v_res IS DISTINCT FROM 'Don da den gio bat dau' OR NOT EXISTS (
        SELECT 1 FROM dat_san WHERE ma_dat_san = 'DS013' AND trang_thai_dat = 'Cho xac nhan'
    ) THEN
        RAISE EXCEPTION 'Expired confirmation modified DS013 or returned %', v_res;
    END IF;
    -- Use a future date for the existing success and service checks inside this rollback.
    UPDATE dat_san SET ngay_dat = CURRENT_DATE + 3650 WHERE ma_dat_san = 'DS013';
    SELECT fn_xac_nhan_don_dat_san('DS013') INTO v_res;
    IF v_res <> 'Xac nhan don dat san thanh cong' THEN
        RAISE EXCEPTION 'Expected confirm success for DS013, got %', v_res;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM dat_san WHERE ma_dat_san = 'DS013' AND trang_thai_dat = 'Da xac nhan'
    ) THEN
        RAISE EXCEPTION 'Booking DS013 not transitioned to Da xac nhan';
    END IF;

    -- 6. Adding service to cancelled booking DS012 must be rejected
    SELECT fn_them_dich_vu_cho_don('DS012', 'DV01', 3) INTO v_res;
    IF v_res <> 'Don dat san khong ton tai hoac da bi huy' THEN
        RAISE EXCEPTION 'Expected cancelled booking service rejection for DS012, got %', v_res;
    END IF;

    -- 7. Adding and deleting service on DS013 must trigger actual price + total recomputation
    SELECT tong_tien_dich_vu INTO v_before_svc FROM thanh_toan WHERE ma_dat_san = 'DS013';
    SELECT fn_them_dich_vu_cho_don('DS013', 'DV01', 3) INTO v_res;
    IF v_res <> 'Them dich vu vao don thanh cong' THEN
        RAISE EXCEPTION 'Expected add service success for DS013, got %', v_res;
    END IF;

    SELECT tong_tien_dich_vu INTO v_after_add_svc FROM thanh_toan WHERE ma_dat_san = 'DS013';
    IF v_after_add_svc <> v_before_svc + (3 * v_dv01_price) THEN
        RAISE EXCEPTION 'tg_cap_nhat_tien_dich_vu INSERT mismatch: before %, after %, expected %',
            v_before_svc, v_after_add_svc, v_before_svc + (3 * v_dv01_price);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM thanh_toan
        WHERE ma_dat_san = 'DS013' AND tong_tien = tong_tien_san + v_after_add_svc
    ) THEN
        RAISE EXCEPTION 'tg_cap_nhat_tien_dich_vu INSERT tong_tien mismatch for DS013';
    END IF;

    DELETE FROM chi_tiet_dich_vu WHERE ma_dat_san = 'DS013' AND ma_dich_vu = 'DV01';
    SELECT tong_tien_dich_vu INTO v_after_del_svc FROM thanh_toan WHERE ma_dat_san = 'DS013';
    IF v_after_del_svc <> v_before_svc THEN
        RAISE EXCEPTION 'tg_cap_nhat_tien_dich_vu DELETE mismatch: got %, expected %',
            v_after_del_svc, v_before_svc;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM thanh_toan
        WHERE ma_dat_san = 'DS013' AND tong_tien = tong_tien_san + v_after_del_svc
    ) THEN
        RAISE EXCEPTION 'tg_cap_nhat_tien_dich_vu DELETE tong_tien mismatch for DS013';
    END IF;

    -- 8. Direct INSERT triggers auto invoice creation + payment
    INSERT INTO dat_san (
        ma_dat_san,
        ngay_dat,
        trang_thai_dat,
        ma_san,
        ma_khach_hang,
        ma_khung_gio
    )
    VALUES (
        'DS_TEST21',
        CURRENT_DATE + 3651,
        'Cho xac nhan',
        'S01',
        'KH01',
        'KG03'
    );

    SELECT fn_thanh_toan_hoa_don('DS_TEST21') INTO v_res;
    IF v_res IS DISTINCT FROM 'Don dat san chua duoc xac nhan' THEN
        RAISE EXCEPTION 'Pending payment must be rejected, got %', v_res;
    END IF;
    SELECT fn_xac_nhan_don_dat_san('DS_TEST21') INTO v_res;
    IF v_res IS DISTINCT FROM 'Xac nhan don dat san thanh cong' THEN
        RAISE EXCEPTION 'Expected confirmation, got %', v_res;
    END IF;

    SELECT fn_thanh_toan_hoa_don('DS_TEST21') INTO v_res;
    IF v_res <> 'Thanh toan hoa don thanh cong' THEN
        RAISE EXCEPTION 'Expected payment success for DS_TEST21, got %', v_res;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM thanh_toan
        WHERE ma_dat_san = 'DS_TEST21'
          AND trang_thai_thanh_toan = 'Da thanh toan'
          AND tong_tien = v_expected_price
    ) THEN
        RAISE EXCEPTION 'Expected paid invoice for DS_TEST21 with total %', v_expected_price;
    END IF;
END $$;

ROLLBACK;
