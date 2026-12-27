-- Migration 002 - Atomic sequence-based allocation for customer/account IDs (A2)
-- Forward migration for existing databases. Preserves all existing identifiers and FKs.
-- Never rewinds issued sequence values.
-- After manual imports or fixture loads containing KH<n> / TK_KH<n> IDs, run:
--   SELECT fn_sync_khach_hang_seq();
-- Live cutover note: apply this migration while registration traffic is paused/drained
-- so in-flight calls to the legacy MAX()-based function cannot insert above the synced watermark.
-- Raw out-of-band nextval('seq_khach_hang_id') calls outside fn_dang_ky_khach_hang()
-- are not coordinated by the advisory lock below.

BEGIN;
SET LOCAL search_path = public;

CREATE SEQUENCE IF NOT EXISTS seq_khach_hang_id
    AS BIGINT
    MINVALUE 1
    MAXVALUE 999999999999999
    NO CYCLE
    CACHE 1;

-- IF NOT EXISTS does not validate relation kind, allocation rules or ownership.
-- Reject drift before replacing functions or changing nontransactional state.
DO $guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_sequence s JOIN pg_class c ON c.oid=s.seqrelid
    WHERE s.seqrelid=to_regclass('public.seq_khach_hang_id')
      AND c.relpersistence='p' AND s.seqtypid='bigint'::regtype
      AND s.seqstart=1 AND s.seqmin=1 AND s.seqmax=999999999999999
      AND s.seqincrement=1 AND s.seqcache=1 AND NOT s.seqcycle
      AND NOT EXISTS (
        SELECT FROM pg_depend d WHERE d.classid='pg_class'::regclass
          AND d.objid=s.seqrelid AND d.deptype IN ('a','i','e'))
      AND NOT EXISTS (
        SELECT FROM pg_depend d WHERE d.refclassid='pg_class'::regclass
          AND d.refobjid=s.seqrelid AND d.classid='pg_attrdef'::regclass)
  ) THEN
    RAISE EXCEPTION 'Incompatible public.seq_khach_hang_id: require standalone persistent bigint, start/min/increment/cache 1, max 999999999999999, NO CYCLE, no column defaults';
  END IF;
  IF EXISTS (SELECT FROM public.seq_khach_hang_id WHERE is_called AND last_value >= 999999999999999)
     OR EXISTS (SELECT FROM khach_hang WHERE substring(ma_khach_hang FROM '^KH([0-9]+)$')::numeric = 999999999999999)
     OR EXISTS (SELECT FROM tai_khoan WHERE substring(ma_tai_khoan FROM '^TK_KH([0-9]+)$')::numeric = 999999999999999) THEN
    RAISE EXCEPTION 'Customer identifier capacity exhausted';
  END IF;
END;
$guard$;

CREATE OR REPLACE FUNCTION fn_sync_khach_hang_seq()
RETURNS BIGINT
LANGUAGE plpgsql
AS $$
DECLARE
    v_max_id NUMERIC;
    v_last_value BIGINT;
    v_is_called BOOLEAN;
    v_effective BIGINT;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('seq_khach_hang_id', 0));
    LOCK TABLE tai_khoan, khach_hang IN SHARE ROW EXCLUSIVE MODE;

    SELECT COALESCE(MAX(suffix_num), 0)
    INTO v_max_id
    FROM (
        SELECT CAST(SUBSTRING(ma_khach_hang FROM 3) AS NUMERIC) AS suffix_num
        FROM khach_hang
        WHERE ma_khach_hang ~ '^KH[0-9]+$'
        UNION ALL
        SELECT CAST(SUBSTRING(ma_tai_khoan FROM 6) AS NUMERIC) AS suffix_num
        FROM tai_khoan
        WHERE ma_tai_khoan ~ '^TK_KH[0-9]+$'
    ) existing_ids;

    IF v_max_id > 999999999999999 THEN
        RAISE EXCEPTION 'Customer/account numeric suffix % exceeds VARCHAR(20) limit for TK_KH prefix (max 999999999999999)', v_max_id
            USING ERRCODE = 'numeric_value_out_of_range';
    END IF;

    SELECT last_value, is_called
    INTO v_last_value, v_is_called
    FROM seq_khach_hang_id;

    IF v_max_id > 0 AND (
        (NOT v_is_called AND v_max_id >= v_last_value)
        OR (v_is_called AND v_max_id > v_last_value)
    ) THEN
        PERFORM setval('seq_khach_hang_id', v_max_id::BIGINT, true);
        v_effective := v_max_id::BIGINT;
    ELSIF v_is_called THEN
        v_effective := v_last_value;
    ELSE
        v_effective := v_last_value - 1;
    END IF;

    RETURN v_effective;
END;
$$;

CREATE OR REPLACE FUNCTION fn_dang_ky_khach_hang(
    p_ten_dang_nhap VARCHAR,
    p_mat_khau VARCHAR,
    p_ho_va_ten VARCHAR,
    p_sdt VARCHAR
)
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
    v_stt BIGINT;
    v_suffix TEXT;
    v_ma_tai_khoan VARCHAR(20);
    v_ma_khach_hang VARCHAR(20);
BEGIN
    IF EXISTS (
        SELECT 1
        FROM tai_khoan
        WHERE ten_dang_nhap = p_ten_dang_nhap
    ) THEN
        RETURN 'Ten dang nhap da ton tai';
    END IF;

    IF p_mat_khau NOT LIKE '$2a$%' AND OCTET_LENGTH(p_mat_khau) > 72 THEN
        RETURN 'Mat khau qua dai';
    END IF;

    PERFORM pg_advisory_xact_lock_shared(hashtextextended('seq_khach_hang_id', 0));

    v_stt := nextval('seq_khach_hang_id');
    v_suffix := CASE
        WHEN v_stt < 100 THEN LPAD(v_stt::TEXT, 2, '0')
        ELSE v_stt::TEXT
    END;

    v_ma_khach_hang := 'KH' || v_suffix;
    v_ma_tai_khoan := 'TK_KH' || v_suffix;

    INSERT INTO tai_khoan (
        ma_tai_khoan,
        ten_dang_nhap,
        mat_khau,
        vai_tro,
        trang_thai
    )
    VALUES (
        v_ma_tai_khoan,
        p_ten_dang_nhap,
        CASE
            WHEN p_mat_khau LIKE '$2a$%' THEN p_mat_khau
            ELSE crypt(p_mat_khau, gen_salt('bf', 12))
        END,
        'Khach hang',
        'Hoat dong'
    );

    INSERT INTO khach_hang (
        ma_khach_hang,
        ho_va_ten,
        sdt,
        ma_tai_khoan
    )
    VALUES (
        v_ma_khach_hang,
        p_ho_va_ten,
        p_sdt,
        v_ma_tai_khoan
    );

    RETURN 'Dang ky khach hang thanh cong: ' || v_ma_khach_hang;
END;
$$;

-- Keep setval last. Rollback cannot undo it on an existing sequence.
SELECT fn_sync_khach_hang_seq();
COMMIT;
