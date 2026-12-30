-- After 006, pause writes and run as the table and function owner.
-- Rebuild the primary index under ACCESS EXCLUSIVE. Never rewrite financial rows.
-- A two-column downgrade would lose distinct prices. Restore a pre-upgrade backup instead.
BEGIN;
SET LOCAL search_path = public, pg_catalog;
LOCK TABLE chi_tiet_dich_vu IN ACCESS EXCLUSIVE MODE;

DO $upgrade$
DECLARE
    key_columns text[];
BEGIN
    SELECT array_agg(a.attname::text ORDER BY k.pos) INTO key_columns
    FROM pg_constraint c
    CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY k(num, pos)
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.num
    WHERE c.conrelid = 'public.chi_tiet_dich_vu'::regclass
      AND c.contype = 'p' AND c.conname = 'pk_chi_tiet_dich_vu';

    IF key_columns = ARRAY['ma_dat_san', 'ma_dich_vu'] THEN
        ALTER TABLE chi_tiet_dich_vu
            DROP CONSTRAINT pk_chi_tiet_dich_vu,
            ADD CONSTRAINT pk_chi_tiet_dich_vu PRIMARY KEY (ma_dat_san, ma_dich_vu, don_gia);
    ELSIF key_columns IS DISTINCT FROM ARRAY['ma_dat_san', 'ma_dich_vu', 'don_gia'] THEN
        RAISE EXCEPTION 'Unexpected service detail primary key';
    END IF;
END;
$upgrade$;

CREATE OR REPLACE FUNCTION fn_them_san_bong(
    p_ma_san VARCHAR,
    p_ten_san VARCHAR,
    p_dia_chi VARCHAR,
    p_loai_san VARCHAR,
    p_gia_thue NUMERIC,
    p_ma_chu_san VARCHAR,
    p_ma_khu_vuc VARCHAR
)
RETURNS TEXT
LANGUAGE plpgsql
AS $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM san_bong
        WHERE ma_san = p_ma_san
    ) THEN
        RETURN 'Ma san da ton tai';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM chu_san
        WHERE ma_chu_san = p_ma_chu_san
    ) THEN
        RETURN 'Chu san khong ton tai';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM khu_vuc
        WHERE ma_khu_vuc = p_ma_khu_vuc
    ) THEN
        RETURN 'Khu vuc khong ton tai';
    END IF;

    IF p_loai_san NOT IN ('San 5 nguoi', 'San 7 nguoi', 'San 11 nguoi') THEN
        RETURN 'Loai san khong hop le';
    END IF;

    IF p_gia_thue IS NULL OR p_gia_thue NOT BETWEEN 0.01 AND 10000000
       OR p_gia_thue <> round(p_gia_thue, 2) THEN
        RETURN 'Gia thue khong hop le';
    END IF;

    INSERT INTO san_bong (
        ma_san,
        ten_san,
        dia_chi,
        loai_san,
        gia_thue,
        trang_thai,
        ma_chu_san,
        ma_khu_vuc
    )
    VALUES (
        p_ma_san,
        p_ten_san,
        p_dia_chi,
        p_loai_san,
        p_gia_thue,
        'Hoat dong',
        p_ma_chu_san,
        p_ma_khu_vuc
    );

    RETURN 'Them san bong thanh cong';
END;
$$;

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
    IF p_so_luong IS NULL OR p_so_luong NOT BETWEEN 1 AND 20 THEN
        RETURN 'So luong dich vu phai tu 1 den 20';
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
    ON CONFLICT (ma_dat_san, ma_dich_vu, don_gia)
    DO UPDATE
    SET so_luong = chi_tiet_dich_vu.so_luong + EXCLUDED.so_luong;

    RETURN 'Them dich vu vao don thanh cong';
END;
$$;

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

    -- Reject incomplete or inconsistent snapshots, never reprice them from the catalog.
    IF NOT EXISTS (
        SELECT 1
        FROM thanh_toan tt JOIN dat_san ds USING (ma_dat_san)
        WHERE tt.ma_dat_san = p_ma_dat_san
          AND ds.tien_san BETWEEN 0.01 AND 9999999999.99
          AND tt.tong_tien BETWEEN 0.01 AND 9999999999.99
          AND tt.tong_tien_san = ds.tien_san
          AND tt.tong_tien = tt.tong_tien_san + tt.tong_tien_dich_vu
          AND tt.tong_tien_dich_vu = (
              SELECT CASE WHEN bool_or(thanh_tien IS DISTINCT FROM so_luong * don_gia)
                          THEN NULL ELSE COALESCE(sum(thanh_tien), 0) END
              FROM chi_tiet_dich_vu WHERE ma_dat_san = p_ma_dat_san
          )
    ) THEN
        RETURN 'Tong tien hoa don khong hop le';
    END IF;

    UPDATE thanh_toan
    SET trang_thai_thanh_toan = 'Da thanh toan'
    WHERE ma_dat_san = p_ma_dat_san;

    RETURN 'Thanh toan hoa don thanh cong';
END;
$$;

CREATE OR REPLACE FUNCTION trg_tinh_tien_san()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_gia_thue NUMERIC(12,2);
    v_la_gio_diem BOOLEAN;
BEGIN
    SELECT gia_thue
    INTO v_gia_thue
    FROM san_bong
    WHERE ma_san = NEW.ma_san;

    SELECT la_gio_diem
    INTO v_la_gio_diem
    FROM khung_gio
    WHERE ma_khung_gio = NEW.ma_khung_gio;

    IF v_gia_thue IS NULL THEN
        RAISE EXCEPTION 'San bong khong ton tai';
    END IF;

    IF v_gia_thue NOT BETWEEN 0.01 AND 9999999999.99 THEN
        RAISE EXCEPTION 'Gia thue khong hop le';
    END IF;

    IF v_la_gio_diem IS NULL THEN
        RAISE EXCEPTION 'Khung gio khong ton tai';
    END IF;

    IF v_la_gio_diem = TRUE THEN
        NEW.tien_san := v_gia_thue * 1.2;
    ELSE
        NEW.tien_san := v_gia_thue;
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION trg_tinh_tien_chi_tiet_dich_vu()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_don_gia NUMERIC(12,2);
BEGIN
    -- The limit applies to one addition, not the accumulated price batch.
    IF TG_OP = 'UPDATE' THEN
        IF (NEW.ma_dat_san, NEW.ma_dich_vu, NEW.don_gia)
           IS DISTINCT FROM (OLD.ma_dat_san, OLD.ma_dich_vu, OLD.don_gia)
           OR OLD.thanh_tien IS DISTINCT FROM OLD.so_luong * OLD.don_gia THEN
            RAISE EXCEPTION 'Chi tiet dich vu khong hop le';
        END IF;
        IF NEW.so_luong - OLD.so_luong NOT BETWEEN 1 AND 20 THEN
            RAISE EXCEPTION 'So luong dich vu phai tu 1 den 20';
        END IF;
    ELSIF NEW.so_luong NOT BETWEEN 1 AND 20 THEN
        RAISE EXCEPTION 'So luong dich vu phai tu 1 den 20';
    END IF;

    SELECT don_gia
    INTO v_don_gia
    FROM dich_vu
    WHERE ma_dich_vu = NEW.ma_dich_vu FOR SHARE;

    IF v_don_gia IS NULL THEN
        RAISE EXCEPTION 'Dich vu khong ton tai';
    ELSIF v_don_gia NOT BETWEEN 0 AND 9999999999.99 THEN
        RAISE EXCEPTION 'Don gia dich vu khong hop le' USING ERRCODE = '22003';
    END IF;

    -- INSERT runs before conflict detection. Never extend an old price at a new rate.
    IF TG_OP = 'UPDATE' AND OLD.don_gia IS DISTINCT FROM v_don_gia THEN
        RAISE EXCEPTION 'Don gia dich vu da thay doi';
    END IF;
    NEW.don_gia := v_don_gia;
    NEW.thanh_tien := NEW.so_luong * v_don_gia;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION trg_cap_nhat_tien_dich_vu()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_ma_dat_san VARCHAR;
    v_tong_dich_vu NUMERIC(12,2);
BEGIN
    IF TG_OP = 'DELETE' THEN
        v_ma_dat_san := OLD.ma_dat_san;
    ELSE
        v_ma_dat_san := NEW.ma_dat_san;
    END IF;

    -- Also cover direct detail writes. Raise to roll back the entire statement.
    PERFORM 1 FROM dat_san
    WHERE ma_dat_san = v_ma_dat_san AND trang_thai_dat = 'Da xac nhan' FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Don dat san chua duoc xac nhan';
    END IF;
    PERFORM 1 FROM thanh_toan
    WHERE ma_dat_san = v_ma_dat_san AND trang_thai_thanh_toan = 'Chua thanh toan' FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Trang thai hoa don khong hop le';
    END IF;

    SELECT COALESCE(SUM(thanh_tien), 0)
    INTO v_tong_dich_vu
    FROM chi_tiet_dich_vu
    WHERE ma_dat_san = v_ma_dat_san;

    UPDATE thanh_toan
    SET tong_tien_dich_vu = v_tong_dich_vu,
        tong_tien = tong_tien_san + v_tong_dich_vu
    WHERE ma_dat_san = v_ma_dat_san;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE VIEW v_dich_vu_ban_chay AS
SELECT
    dv.ma_dich_vu,
    dv.ten_dv,
    dv.don_gia,
    SUM(ct.so_luong) AS tong_so_luong_ban,
    COUNT(DISTINCT ct.ma_dat_san) AS so_don_su_dung,
    SUM(ct.thanh_tien) AS doanh_thu_dich_vu
FROM chi_tiet_dich_vu ct
JOIN dich_vu dv
    ON ct.ma_dich_vu = dv.ma_dich_vu
JOIN dat_san ds
    ON ct.ma_dat_san = ds.ma_dat_san
JOIN thanh_toan tt
    ON ds.ma_dat_san = tt.ma_dat_san
WHERE ds.trang_thai_dat = 'Da xac nhan'
  AND tt.trang_thai_thanh_toan = 'Da thanh toan'
GROUP BY
    dv.ma_dich_vu,
    dv.ten_dv,
    dv.don_gia;

COMMIT;
