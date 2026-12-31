-- =====================================================
-- 04_triggers.sql
-- Trigger functions va triggers cho FootballBookingSystem
-- Chay sau:
--   01_schema.sql
--   01_slots.sql (02_seed.sql only for demo/regression)
--   03_functions.sql
-- =====================================================

-- =====================================================
-- XOA TRIGGER CU NEU CO
-- =====================================================

DROP TRIGGER IF EXISTS tg_kiem_tra_trung_lich ON dat_san;
DROP TRIGGER IF EXISTS tg_tinh_tien_san ON dat_san;
DROP TRIGGER IF EXISTS tg_tao_hoa_don ON dat_san;
DROP TRIGGER IF EXISTS tg_tinh_tien_chi_tiet_dich_vu ON chi_tiet_dich_vu;
DROP TRIGGER IF EXISTS tg_cap_nhat_tien_dich_vu ON chi_tiet_dich_vu;

-- =====================================================
-- XOA TRIGGER FUNCTION CU NEU CO
-- =====================================================

DROP FUNCTION IF EXISTS trg_kiem_tra_trung_lich();
DROP FUNCTION IF EXISTS trg_tinh_tien_san();
DROP FUNCTION IF EXISTS trg_tao_hoa_don();
DROP FUNCTION IF EXISTS trg_tinh_tien_chi_tiet_dich_vu();
DROP FUNCTION IF EXISTS trg_cap_nhat_tien_dich_vu();

-- =====================================================
-- TRIGGER DAT SAN VA THANH TOAN
-- =====================================================

-- Trigger 1. Kiem tra trung lich dat san
CREATE OR REPLACE FUNCTION trg_kiem_tra_trung_lich()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.trang_thai_dat IS DISTINCT FROM 'Da huy'
       AND EXISTS (
            SELECT 1
            FROM dat_san ds
            WHERE ds.ma_san = NEW.ma_san
              AND ds.ma_khung_gio = NEW.ma_khung_gio
              AND ds.ngay_dat = NEW.ngay_dat
              AND ds.trang_thai_dat IS DISTINCT FROM 'Da huy'
              AND ds.ma_dat_san <> NEW.ma_dat_san
       ) THEN
        RAISE EXCEPTION 'San da duoc dat trong ngay va khung gio nay';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER tg_kiem_tra_trung_lich
BEFORE INSERT OR UPDATE ON dat_san
FOR EACH ROW
EXECUTE FUNCTION trg_kiem_tra_trung_lich();


-- Trigger 2. Tu tinh tien san, gio diem tang 20 phan tram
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

CREATE TRIGGER tg_tinh_tien_san
BEFORE INSERT ON dat_san
FOR EACH ROW
EXECUTE FUNCTION trg_tinh_tien_san();


-- Trigger 3. Tu tao hoa don sau khi them don dat san
CREATE OR REPLACE FUNCTION trg_tao_hoa_don()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    INSERT INTO thanh_toan (
        ma_thanh_toan,
        tong_tien_san,
        tong_tien_dich_vu,
        tong_tien,
        trang_thai_thanh_toan,
        ma_dat_san
    )
    VALUES (
        'TT_' || NEW.ma_dat_san,
        NEW.tien_san,
        0,
        NEW.tien_san,
        'Chua thanh toan',
        NEW.ma_dat_san
    );

    RETURN NEW;
END;
$$;

CREATE TRIGGER tg_tao_hoa_don
AFTER INSERT ON dat_san
FOR EACH ROW
EXECUTE FUNCTION trg_tao_hoa_don();


-- Trigger 4. Tu tinh don gia va thanh tien cua chi tiet dich vu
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

CREATE TRIGGER tg_tinh_tien_chi_tiet_dich_vu
BEFORE INSERT OR UPDATE ON chi_tiet_dich_vu
FOR EACH ROW
EXECUTE FUNCTION trg_tinh_tien_chi_tiet_dich_vu();


-- Trigger 5. Cap nhat tong tien dich vu va tong tien hoa don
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

CREATE TRIGGER tg_cap_nhat_tien_dich_vu
AFTER INSERT OR UPDATE OR DELETE ON chi_tiet_dich_vu
FOR EACH ROW
EXECUTE FUNCTION trg_cap_nhat_tien_dich_vu();

-- Stamp the first observed event at row-write time, after any row lock wait.
-- Never accept timestamps supplied by INSERT or UPDATE. A NULL on an old row
-- stays unknown until a real transition, not a rewrite of the same state.
CREATE OR REPLACE FUNCTION trg_thoi_diem_dat_san()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    event_time TIMESTAMPTZ := clock_timestamp();
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.thoi_diem_tao := event_time;
        NEW.thoi_diem_xac_nhan := CASE WHEN NEW.trang_thai_dat = 'Da xac nhan' THEN event_time END;
        NEW.thoi_diem_huy := CASE WHEN NEW.trang_thai_dat = 'Da huy' THEN event_time END;
    ELSE
        NEW.thoi_diem_tao := OLD.thoi_diem_tao;
        NEW.thoi_diem_xac_nhan := OLD.thoi_diem_xac_nhan;
        NEW.thoi_diem_huy := OLD.thoi_diem_huy;
        IF NEW.trang_thai_dat IS DISTINCT FROM OLD.trang_thai_dat THEN
            IF NEW.trang_thai_dat = 'Da xac nhan' AND OLD.thoi_diem_xac_nhan IS NULL THEN
                NEW.thoi_diem_xac_nhan := event_time;
            ELSIF NEW.trang_thai_dat = 'Da huy' AND OLD.thoi_diem_huy IS NULL THEN
                NEW.thoi_diem_huy := event_time;
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER tg_thoi_diem_dat_san
BEFORE INSERT OR UPDATE ON dat_san
FOR EACH ROW EXECUTE FUNCTION trg_thoi_diem_dat_san();

CREATE OR REPLACE FUNCTION trg_thoi_diem_thanh_toan()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.thoi_diem_thanh_toan := CASE WHEN NEW.trang_thai_thanh_toan = 'Da thanh toan'
            THEN clock_timestamp() END;
    ELSE
        NEW.thoi_diem_thanh_toan := OLD.thoi_diem_thanh_toan;
        IF NEW.trang_thai_thanh_toan = 'Da thanh toan'
           AND OLD.trang_thai_thanh_toan IS DISTINCT FROM NEW.trang_thai_thanh_toan
           AND OLD.thoi_diem_thanh_toan IS NULL THEN
            NEW.thoi_diem_thanh_toan := clock_timestamp();
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER tg_thoi_diem_thanh_toan
BEFORE INSERT OR UPDATE ON thanh_toan
FOR EACH ROW EXECUTE FUNCTION trg_thoi_diem_thanh_toan();
