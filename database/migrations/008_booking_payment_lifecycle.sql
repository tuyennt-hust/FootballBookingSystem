-- Run as schema owner after 007, with application traffic stopped.
BEGIN;
SET LOCAL search_path = public, pg_catalog;
LOCK TABLE dat_san, thanh_toan IN ACCESS EXCLUSIVE MODE;

ALTER TABLE dat_san
    ADD COLUMN IF NOT EXISTS thoi_diem_tao TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS thoi_diem_xac_nhan TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS thoi_diem_huy TIMESTAMPTZ;
ALTER TABLE thanh_toan
    ADD COLUMN IF NOT EXISTS thoi_diem_thanh_toan TIMESTAMPTZ;

DO $check$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE ((attrelid = 'dat_san'::regclass
                AND attname IN ('thoi_diem_tao', 'thoi_diem_xac_nhan', 'thoi_diem_huy'))
            OR (attrelid = 'thanh_toan'::regclass AND attname = 'thoi_diem_thanh_toan'))
          AND (atttypid <> 'timestamptz'::regtype OR attnotnull OR atthasdef OR atttypmod <> -1)
    ) THEN
        RAISE EXCEPTION 'Incompatible lifecycle columns';
    END IF;
END;
$check$;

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

CREATE OR REPLACE VIEW v_doi_soat_hoa_don AS
SELECT ds.ma_dat_san, ds.ngay_dat, ds.ma_san, ds.ma_khach_hang,
       ds.trang_thai_dat, ds.tien_san, tt.ma_thanh_toan,
       tt.tong_tien_san, tt.tong_tien_dich_vu, tt.tong_tien,
       tt.trang_thai_thanh_toan, tt.thoi_diem_thanh_toan,
       CASE
         WHEN tt.ma_thanh_toan IS NULL THEN 'missing_invoice'
         WHEN ds.trang_thai_dat IS NULL THEN 'unknown_booking'
         WHEN tt.trang_thai_thanh_toan IS NULL THEN 'unknown_payment'
         WHEN ds.trang_thai_dat = 'Da huy' THEN
           CASE WHEN tt.trang_thai_thanh_toan = 'Da thanh toan' THEN 'ineligible_paid'
                WHEN tt.tong_tien_san = 0 AND tt.tong_tien_dich_vu = 0 AND tt.tong_tien = 0
                  THEN 'not_required'
                ELSE 'invalid_total' END
         WHEN (ds.tien_san BETWEEN 0.01 AND 9999999999.99
           AND tt.tong_tien BETWEEN 0.01 AND 9999999999.99
           AND tt.tong_tien_san = ds.tien_san
           AND tt.tong_tien = tt.tong_tien_san + tt.tong_tien_dich_vu
           AND tt.tong_tien_dich_vu = COALESCE(lines.amount, 0)
           AND lines.invalid IS NOT TRUE) IS NOT TRUE THEN 'invalid_total'
         WHEN ds.trang_thai_dat = 'Cho xac nhan' THEN
           CASE WHEN tt.trang_thai_thanh_toan = 'Da thanh toan' THEN 'ineligible_paid'
                ELSE 'not_eligible' END
         WHEN tt.trang_thai_thanh_toan = 'Da thanh toan' THEN 'paid'
         ELSE 'unpaid'
       END AS financial_state
FROM dat_san ds
LEFT JOIN thanh_toan tt ON tt.ma_dat_san = ds.ma_dat_san
LEFT JOIN (
    SELECT ma_dat_san, sum(thanh_tien) AS amount,
           bool_or(thanh_tien IS DISTINCT FROM so_luong * don_gia) AS invalid
    FROM chi_tiet_dich_vu GROUP BY ma_dat_san
) lines ON lines.ma_dat_san = ds.ma_dat_san;

CREATE OR REPLACE VIEW v_lich_dat_san_chi_tiet AS
SELECT
    ds.ma_dat_san,
    ds.ngay_dat,
    kg.ma_khung_gio,
    kg.gio_bat_dau,
    kg.gio_ket_thuc,
    kh.ma_khach_hang,
    kh.ho_va_ten AS ten_khach_hang,
    kh.sdt,
    sb.ma_san,
    sb.ten_san,
    sb.loai_san,
    sb.dia_chi,
    kv.ma_khu_vuc,
    kv.ten_khu_vuc,
    kv.quan_huyen,
    ds.trang_thai_dat,
    ds.tien_san,
    tt.ma_thanh_toan,
    tt.tong_tien_san,
    tt.tong_tien_dich_vu,
    tt.tong_tien,
    tt.trang_thai_thanh_toan,
    tt.financial_state
FROM dat_san ds
JOIN khach_hang kh
    ON ds.ma_khach_hang = kh.ma_khach_hang
JOIN san_bong sb
    ON ds.ma_san = sb.ma_san
JOIN khu_vuc kv
    ON sb.ma_khu_vuc = kv.ma_khu_vuc
JOIN khung_gio kg
    ON ds.ma_khung_gio = kg.ma_khung_gio
JOIN v_doi_soat_hoa_don tt
    ON ds.ma_dat_san = tt.ma_dat_san;

CREATE OR REPLACE VIEW v_doanh_thu_theo_san AS
SELECT
    sb.ma_san,
    sb.ten_san,
    sb.loai_san,
    sb.dia_chi,
    COUNT(ds.ma_dat_san) AS so_luot_dat,
    SUM(tt.tong_tien_san) AS doanh_thu_tien_san,
    SUM(tt.tong_tien_dich_vu) AS doanh_thu_dich_vu,
    SUM(tt.tong_tien) AS tong_doanh_thu
FROM san_bong sb
JOIN dat_san ds
    ON sb.ma_san = ds.ma_san
JOIN v_doi_soat_hoa_don tt
    ON ds.ma_dat_san = tt.ma_dat_san
WHERE tt.financial_state = 'paid'
GROUP BY
    sb.ma_san,
    sb.ten_san,
    sb.loai_san,
    sb.dia_chi;

CREATE OR REPLACE VIEW v_doanh_thu_theo_ngay AS
SELECT
    ds.ngay_dat,
    COUNT(ds.ma_dat_san) AS so_luot_dat,
    SUM(tt.tong_tien_san) AS doanh_thu_tien_san,
    SUM(tt.tong_tien_dich_vu) AS doanh_thu_dich_vu,
    SUM(tt.tong_tien) AS tong_doanh_thu
FROM dat_san ds
JOIN v_doi_soat_hoa_don tt
    ON ds.ma_dat_san = tt.ma_dat_san
WHERE tt.financial_state = 'paid'
GROUP BY ds.ngay_dat;

CREATE OR REPLACE VIEW v_doanh_thu_theo_ngay_tung_san AS
SELECT
    ds.ngay_dat,
    sb.ma_san,
    sb.ten_san,
    sb.loai_san,
    sb.dia_chi,
    COUNT(ds.ma_dat_san) AS so_luot_dat,
    SUM(tt.tong_tien_san) AS doanh_thu_tien_san,
    SUM(tt.tong_tien_dich_vu) AS doanh_thu_dich_vu,
    SUM(tt.tong_tien) AS tong_doanh_thu
FROM dat_san ds
JOIN san_bong sb
    ON ds.ma_san = sb.ma_san
JOIN v_doi_soat_hoa_don tt
    ON ds.ma_dat_san = tt.ma_dat_san
WHERE tt.financial_state = 'paid'
GROUP BY
    ds.ngay_dat,
    sb.ma_san,
    sb.ten_san,
    sb.loai_san,
    sb.dia_chi;

CREATE OR REPLACE VIEW v_doanh_thu_theo_thang AS
SELECT
    DATE_TRUNC('month', ds.ngay_dat)::DATE AS thang,
    COUNT(ds.ma_dat_san) AS so_luot_dat,
    SUM(tt.tong_tien_san) AS doanh_thu_tien_san,
    SUM(tt.tong_tien_dich_vu) AS doanh_thu_dich_vu,
    SUM(tt.tong_tien) AS tong_doanh_thu
FROM dat_san ds
JOIN v_doi_soat_hoa_don tt
    ON ds.ma_dat_san = tt.ma_dat_san
WHERE tt.financial_state = 'paid'
GROUP BY DATE_TRUNC('month', ds.ngay_dat);

CREATE OR REPLACE VIEW v_doanh_thu_theo_khu_vuc AS
SELECT
    kv.ma_khu_vuc,
    kv.ten_khu_vuc,
    kv.quan_huyen,
    COUNT(DISTINCT sb.ma_san) AS so_luong_san,
    COUNT(ds.ma_dat_san) AS so_luot_dat,
    SUM(tt.tong_tien_san) AS doanh_thu_tien_san,
    SUM(tt.tong_tien_dich_vu) AS doanh_thu_dich_vu,
    SUM(tt.tong_tien) AS tong_doanh_thu
FROM khu_vuc kv
JOIN san_bong sb
    ON kv.ma_khu_vuc = sb.ma_khu_vuc
JOIN dat_san ds
    ON sb.ma_san = ds.ma_san
JOIN v_doi_soat_hoa_don tt
    ON ds.ma_dat_san = tt.ma_dat_san
WHERE tt.financial_state = 'paid'
GROUP BY
    kv.ma_khu_vuc,
    kv.ten_khu_vuc,
    kv.quan_huyen;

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
JOIN v_doi_soat_hoa_don tt
    ON ds.ma_dat_san = tt.ma_dat_san
WHERE tt.financial_state = 'paid'
GROUP BY
    dv.ma_dich_vu,
    dv.ten_dv,
    dv.don_gia;

CREATE OR REPLACE VIEW v_don_chua_thanh_toan AS
SELECT
    ds.ma_dat_san,
    ds.ngay_dat,
    kh.ma_khach_hang,
    kh.ho_va_ten AS ten_khach_hang,
    kh.sdt,
    sb.ma_san,
    sb.ten_san,
    kg.gio_bat_dau,
    kg.gio_ket_thuc,
    tt.tong_tien_san,
    tt.tong_tien_dich_vu,
    tt.tong_tien,
    tt.trang_thai_thanh_toan
FROM v_doi_soat_hoa_don tt
JOIN dat_san ds
    ON tt.ma_dat_san = ds.ma_dat_san
JOIN khach_hang kh
    ON ds.ma_khach_hang = kh.ma_khach_hang
JOIN san_bong sb
    ON ds.ma_san = sb.ma_san
JOIN khung_gio kg
    ON ds.ma_khung_gio = kg.ma_khung_gio
WHERE tt.financial_state = 'unpaid';

CREATE OR REPLACE VIEW v_chi_tiet_hoa_don AS
SELECT
    ds.ma_dat_san,
    kh.ho_va_ten AS ten_khach_hang,
    sb.ten_san,
    ds.ngay_dat,
    kg.gio_bat_dau,
    kg.gio_ket_thuc,
    ds.trang_thai_dat,
    tt.ma_thanh_toan,
    tt.tong_tien_san,
    tt.tong_tien_dich_vu,
    tt.tong_tien,
    tt.trang_thai_thanh_toan,
    tt.financial_state
FROM dat_san ds
JOIN khach_hang kh
    ON ds.ma_khach_hang = kh.ma_khach_hang
JOIN san_bong sb
    ON ds.ma_san = sb.ma_san
JOIN khung_gio kg
    ON ds.ma_khung_gio = kg.ma_khung_gio
JOIN v_doi_soat_hoa_don tt
    ON ds.ma_dat_san = tt.ma_dat_san
WHERE tt.ma_thanh_toan IS NOT NULL;

CREATE OR REPLACE FUNCTION fn_top_10_khach_hang_chi_tieu()
RETURNS TABLE (
    xep_hang BIGINT,
    ma_khach_hang VARCHAR,
    ho_va_ten VARCHAR,
    sdt VARCHAR,
    tong_chi_tieu NUMERIC
)
LANGUAGE plpgsql
AS $$
BEGIN
    RETURN QUERY
    SELECT
        ROW_NUMBER() OVER (ORDER BY SUM(tt.tong_tien) DESC) AS xep_hang,
        kh.ma_khach_hang,
        kh.ho_va_ten,
        NULL::VARCHAR AS sdt,
        SUM(tt.tong_tien) AS tong_chi_tieu
    FROM khach_hang kh
    JOIN dat_san ds
        ON kh.ma_khach_hang = ds.ma_khach_hang
    JOIN v_doi_soat_hoa_don tt
        ON ds.ma_dat_san = tt.ma_dat_san
    WHERE tt.financial_state = 'paid'
      AND ds.trang_thai_dat <> 'Da huy'
    GROUP BY kh.ma_khach_hang, kh.ho_va_ten
    ORDER BY tong_chi_tieu DESC
    LIMIT 10;
END;
$$;

CREATE OR REPLACE FUNCTION fn_phan_loai_khach_hang()
RETURNS TABLE (
    ma_khach_hang VARCHAR,
    ho_va_ten VARCHAR,
    sdt VARCHAR,
    tong_chi_tieu NUMERIC,
    phan_loai TEXT
)
LANGUAGE plpgsql
AS $$
BEGIN
    RETURN QUERY
    SELECT
        kh.ma_khach_hang,
        kh.ho_va_ten,
        NULL::VARCHAR AS sdt,
        COALESCE(SUM(tt.tong_tien), 0) AS tong_chi_tieu,
        CASE
            WHEN COALESCE(SUM(tt.tong_tien), 0) >= 2000000 THEN 'VIP'
            WHEN COALESCE(SUM(tt.tong_tien), 0) >= 500000 THEN 'Than thiet'
            ELSE 'Tiem nang'
        END AS phan_loai
    FROM khach_hang kh
    LEFT JOIN dat_san ds
        ON kh.ma_khach_hang = ds.ma_khach_hang
       AND ds.trang_thai_dat <> 'Da huy'
    LEFT JOIN v_doi_soat_hoa_don tt
        ON ds.ma_dat_san = tt.ma_dat_san
       AND tt.financial_state = 'paid'
    GROUP BY kh.ma_khach_hang, kh.ho_va_ten
    ORDER BY tong_chi_tieu DESC;
END;
$$;

CREATE OR REPLACE FUNCTION fn_dat_san_bong(
    p_ma_dat_san VARCHAR,
    p_ma_khach_hang VARCHAR,
    p_ma_san VARCHAR,
    p_ma_khung_gio VARCHAR,
    p_ngay_dat DATE
)
RETURNS TEXT
LANGUAGE plpgsql
AS $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM dat_san
        WHERE ma_dat_san = p_ma_dat_san
    ) THEN
        RETURN 'Ma dat san da ton tai';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM khach_hang
        WHERE ma_khach_hang = p_ma_khach_hang
    ) THEN
        RETURN 'Khach hang khong ton tai';
    END IF;

    -- Shared locks allow competing slot requests, but serialize with maintenance and account locks.
    PERFORM 1
    FROM san_bong sb
    JOIN chu_san cs ON cs.ma_chu_san = sb.ma_chu_san
    JOIN tai_khoan tk ON tk.ma_tai_khoan = cs.ma_tai_khoan
    WHERE sb.ma_san = p_ma_san AND sb.trang_thai = 'Hoat dong'
      AND tk.vai_tro = 'Chu san' AND tk.trang_thai = 'Hoat dong'
    FOR SHARE OF sb, cs, tk;
    IF NOT FOUND THEN
        RETURN 'San khong ton tai hoac khong hoat dong';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM khung_gio
        WHERE ma_khung_gio = p_ma_khung_gio
    ) THEN
        RETURN 'Khung gio khong ton tai';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM dat_san
        WHERE ma_san = p_ma_san
          AND ma_khung_gio = p_ma_khung_gio
          AND ngay_dat = p_ngay_dat
          AND trang_thai_dat IS DISTINCT FROM 'Da huy'
    ) THEN
        RETURN 'San da duoc dat trong khung gio nay';
    END IF;

    INSERT INTO dat_san (
        ma_dat_san,
        ngay_dat,
        trang_thai_dat,
        ma_san,
        ma_khach_hang,
        ma_khung_gio
    )
    VALUES (
        p_ma_dat_san,
        p_ngay_dat,
        'Cho xac nhan',
        p_ma_san,
        p_ma_khach_hang,
        p_ma_khung_gio
    );

    RETURN 'Dat san thanh cong';
END;
$$;

CREATE OR REPLACE FUNCTION fn_owner_booking_state(
    p_status VARCHAR, p_operational BOOLEAN,
    p_start TIMESTAMP, p_end TIMESTAMP, p_now TIMESTAMP
)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE
        WHEN p_status = 'Da huy' THEN 'cancelled'
        WHEN p_status = 'Da xac nhan' THEN 'confirmed'
        WHEN p_status IS DISTINCT FROM 'Cho xac nhan' THEN 'unknown'
        WHEN p_now >= p_end THEN 'ended'
        WHEN p_now >= p_start THEN 'started'
        WHEN p_operational AND p_now < p_start THEN 'pending'
        ELSE 'unknown'
    END;
$$;

CREATE OR REPLACE FUNCTION fn_xac_nhan_don_dat_san(
    p_ma_dat_san VARCHAR
)
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
    v_booking dat_san%ROWTYPE;
    v_slot khung_gio%ROWTYPE;
BEGIN
    SELECT * INTO v_booking FROM dat_san WHERE ma_dat_san = p_ma_dat_san FOR UPDATE;
    IF NOT FOUND THEN
        RETURN 'Don dat san khong ton tai';
    END IF;

    IF v_booking.trang_thai_dat = 'Da huy' THEN
        RETURN 'Khong the xac nhan don da huy';
    END IF;
    IF v_booking.trang_thai_dat IS DISTINCT FROM 'Cho xac nhan' THEN
        RETURN 'Don khong cho xac nhan';
    END IF;

    PERFORM 1
    FROM san_bong sb
    JOIN chu_san cs ON cs.ma_chu_san = sb.ma_chu_san
    JOIN tai_khoan tk ON tk.ma_tai_khoan = cs.ma_tai_khoan
    WHERE sb.ma_san = v_booking.ma_san AND sb.trang_thai = 'Hoat dong'
      AND tk.vai_tro = 'Chu san' AND tk.trang_thai = 'Hoat dong'
    FOR SHARE OF sb, cs, tk;
    IF NOT FOUND THEN
        RETURN 'San khong ton tai hoac khong hoat dong';
    END IF;
    SELECT * INTO v_slot FROM khung_gio WHERE ma_khung_gio = v_booking.ma_khung_gio FOR SHARE;
    -- Read the clock only after all lock waits, not at transaction start.
    IF fn_owner_booking_state(v_booking.trang_thai_dat, TRUE,
          v_booking.ngay_dat + v_slot.gio_bat_dau, v_booking.ngay_dat + v_slot.gio_ket_thuc,
          clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh') <> 'pending' THEN
        RETURN 'Don da den gio bat dau';
    END IF;

    UPDATE dat_san
    SET trang_thai_dat = 'Da xac nhan'
    WHERE ma_dat_san = p_ma_dat_san;

    RETURN 'Xac nhan don dat san thanh cong';
END;
$$;

COMMIT;
