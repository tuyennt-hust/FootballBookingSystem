-- After 003. Keep the existing trigger binding and unique index.
BEGIN;
SET LOCAL search_path = public;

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

    IF NOT EXISTS (
        SELECT 1
        FROM san_bong
        WHERE ma_san = p_ma_san
          AND trang_thai = 'Hoat dong'
    ) THEN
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

COMMIT;
