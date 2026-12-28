-- After 004, run as the existing function owner with writes paused.
-- Replace in place to retain grants and ownership. Never rewrite historical rows.
BEGIN;
SET LOCAL search_path = public, pg_catalog;

DO $check$
BEGIN
    PERFORM 'public.fn_huy_don_dat_san(varchar)'::regprocedure,
            'public.fn_xac_nhan_don_dat_san(varchar)'::regprocedure,
            'public.fn_them_dich_vu_cho_don(varchar,varchar,integer)'::regprocedure,
            'public.fn_thanh_toan_hoa_don(varchar)'::regprocedure;
END;
$check$;

CREATE OR REPLACE FUNCTION fn_huy_don_dat_san(
    p_ma_dat_san VARCHAR
)
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
    v_booking VARCHAR;
    v_invoice VARCHAR;
BEGIN
    -- Lock the booking before the invoice, including calls outside Express.
    SELECT trang_thai_dat INTO v_booking
    FROM dat_san WHERE ma_dat_san = p_ma_dat_san FOR UPDATE;
    IF NOT FOUND THEN
        RETURN 'Don dat san khong ton tai';
    END IF;

    SELECT trang_thai_thanh_toan INTO v_invoice
    FROM thanh_toan WHERE ma_dat_san = p_ma_dat_san FOR UPDATE;
    IF NOT FOUND THEN
        RETURN 'Hoa don khong ton tai';
    END IF;
    IF v_invoice = 'Da thanh toan' THEN
        RETURN 'Don da thanh toan, khong the huy';
    END IF;
    IF v_invoice IS DISTINCT FROM 'Chua thanh toan' THEN
        RETURN 'Trang thai hoa don khong hop le';
    END IF;

    UPDATE dat_san
    SET trang_thai_dat = 'Da huy'
    WHERE ma_dat_san = p_ma_dat_san;

    UPDATE thanh_toan
    SET tong_tien_san = 0,
        tong_tien_dich_vu = 0,
        tong_tien = 0,
        trang_thai_thanh_toan = 'Chua thanh toan'
    WHERE ma_dat_san = p_ma_dat_san;

    RETURN 'Huy don dat san thanh cong';
END;
$$;


-- 18. Xac nhan don dat san
CREATE OR REPLACE FUNCTION fn_xac_nhan_don_dat_san(
    p_ma_dat_san VARCHAR
)
RETURNS TEXT
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM 1 FROM dat_san WHERE ma_dat_san = p_ma_dat_san FOR UPDATE;
    IF NOT FOUND THEN
        RETURN 'Don dat san khong ton tai';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM dat_san
        WHERE ma_dat_san = p_ma_dat_san
          AND trang_thai_dat = 'Da huy'
    ) THEN
        RETURN 'Khong the xac nhan don da huy';
    END IF;

    UPDATE dat_san
    SET trang_thai_dat = 'Da xac nhan'
    WHERE ma_dat_san = p_ma_dat_san;

    RETURN 'Xac nhan don dat san thanh cong';
END;
$$;


-- 19. Them dich vu vao don dat san
CREATE OR REPLACE FUNCTION fn_them_dich_vu_cho_don(
    p_ma_dat_san VARCHAR,
    p_ma_dich_vu VARCHAR,
    p_so_luong INT
)
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
    v_booking VARCHAR;
    v_invoice VARCHAR;
BEGIN
    IF p_so_luong IS NULL OR p_so_luong <= 0 THEN
        RETURN 'So luong dich vu phai lon hon 0';
    END IF;

    -- Lock the booking before the invoice, including calls outside Express.
    SELECT trang_thai_dat INTO v_booking
    FROM dat_san WHERE ma_dat_san = p_ma_dat_san FOR UPDATE;
    IF NOT FOUND THEN
        RETURN 'Don dat san khong ton tai hoac da bi huy';
    END IF;

    IF v_booking = 'Da huy' THEN
        RETURN 'Don dat san khong ton tai hoac da bi huy';
    END IF;
    IF v_booking IS DISTINCT FROM 'Da xac nhan' THEN
        RETURN 'Don dat san chua duoc xac nhan';
    END IF;

    SELECT trang_thai_thanh_toan INTO v_invoice
    FROM thanh_toan WHERE ma_dat_san = p_ma_dat_san FOR UPDATE;
    IF NOT FOUND THEN
        RETURN 'Hoa don khong ton tai';
    END IF;
    IF v_invoice = 'Da thanh toan' THEN
        RETURN 'Hoa don da duoc thanh toan truoc do';
    END IF;
    IF v_invoice IS DISTINCT FROM 'Chua thanh toan' THEN
        RETURN 'Trang thai hoa don khong hop le';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM dich_vu
        WHERE ma_dich_vu = p_ma_dich_vu
    ) THEN
        RETURN 'Dich vu khong ton tai';
    END IF;

    INSERT INTO chi_tiet_dich_vu (
        ma_dat_san,
        ma_dich_vu,
        so_luong,
        don_gia,
        thanh_tien
    )
    VALUES (
        p_ma_dat_san,
        p_ma_dich_vu,
        p_so_luong,
        0,
        0
    )
    ON CONFLICT (ma_dat_san, ma_dich_vu)
    DO UPDATE
    SET so_luong = chi_tiet_dich_vu.so_luong + EXCLUDED.so_luong;

    RETURN 'Them dich vu vao don thanh cong';
END;
$$;


-- 22. Thanh toan hoa don
CREATE OR REPLACE FUNCTION fn_thanh_toan_hoa_don(
    p_ma_dat_san VARCHAR
)
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
    v_booking VARCHAR;
    v_invoice VARCHAR;
BEGIN
    -- Lock the booking before the invoice, including calls outside Express.
    SELECT trang_thai_dat INTO v_booking
    FROM dat_san WHERE ma_dat_san = p_ma_dat_san FOR UPDATE;
    IF NOT FOUND THEN
        RETURN 'Don dat san khong ton tai';
    END IF;

    IF v_booking = 'Da huy' THEN
        RETURN 'Khong the thanh toan don da huy';
    END IF;
    IF v_booking IS DISTINCT FROM 'Da xac nhan' THEN
        RETURN 'Don dat san chua duoc xac nhan';
    END IF;

    SELECT trang_thai_thanh_toan INTO v_invoice
    FROM thanh_toan WHERE ma_dat_san = p_ma_dat_san FOR UPDATE;
    IF NOT FOUND THEN
        RETURN 'Hoa don khong ton tai';
    END IF;
    IF v_invoice = 'Da thanh toan' THEN
        RETURN 'Hoa don da duoc thanh toan truoc do';
    END IF;
    IF v_invoice IS DISTINCT FROM 'Chua thanh toan' THEN
        RETURN 'Trang thai hoa don khong hop le';
    END IF;

    UPDATE thanh_toan
    SET trang_thai_thanh_toan = 'Da thanh toan'
    WHERE ma_dat_san = p_ma_dat_san;

    RETURN 'Thanh toan hoa don thanh cong';
END;
$$;

COMMIT;
