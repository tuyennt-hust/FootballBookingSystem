-- Migration 003 - Enforce active booking uniqueness per slot at database level (A3)
-- Forward migration for existing databases.
-- Fails safely on existing duplicate active bookings; never deletes or modifies rows.
-- Locking note: transactional CREATE UNIQUE INDEX acquires a SHARE lock on dat_san
-- (blocks concurrent INSERT/UPDATE/DELETE, allows SELECT). For large zero-downtime
-- production tables, run the preflight query and CREATE UNIQUE INDEX CONCURRENTLY
-- outside a transaction during a controlled change window.

BEGIN;

LOCK TABLE dat_san IN SHARE MODE;

DO $$
DECLARE
    v_table_oid OID;
    v_conflict_count INTEGER;
    v_conflict_sample TEXT;
    v_existing_oid OID;
    v_existing_table OID;
    v_existing_schema TEXT;
    v_existing_def TEXT;
    v_am_name TEXT;
    v_is_unique BOOLEAN;
    v_is_valid BOOLEAN;
    v_is_ready BOOLEAN;
    v_nkeyatts SMALLINT;
    v_natts SMALLINT;
    v_key_cols TEXT[];
    v_pred TEXT;
BEGIN
    v_table_oid := to_regclass('dat_san');
    IF v_table_oid IS NULL THEN
        RAISE EXCEPTION 'Target table dat_san not found in current search_path'
            USING ERRCODE = 'undefined_table';
    END IF;

    SELECT c.oid,
           i.indrelid,
           n.nspname,
           pg_get_indexdef(c.oid),
           am.amname,
           i.indisunique,
           i.indisvalid,
           i.indisready,
           i.indnkeyatts,
           i.indnatts,
           ARRAY[
               pg_get_indexdef(c.oid, 1, false),
               pg_get_indexdef(c.oid, 2, false),
               pg_get_indexdef(c.oid, 3, false)
           ],
           pg_get_expr(i.indpred, i.indrelid)
    INTO v_existing_oid,
         v_existing_table,
         v_existing_schema,
         v_existing_def,
         v_am_name,
         v_is_unique,
         v_is_valid,
         v_is_ready,
         v_nkeyatts,
         v_natts,
         v_key_cols,
         v_pred
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_am am ON am.oid = c.relam
    LEFT JOIN pg_index i ON i.indexrelid = c.oid
    WHERE n.nspname = (SELECT n2.nspname FROM pg_class t JOIN pg_namespace n2 ON n2.oid = t.relnamespace WHERE t.oid = v_table_oid)
      AND c.relname = 'uq_dat_san_active_slot';

    IF v_existing_oid IS NOT NULL THEN
        IF v_existing_table IS DISTINCT FROM v_table_oid
           OR NOT COALESCE(v_is_unique AND v_is_valid AND v_is_ready, FALSE)
           OR v_am_name <> 'btree'
           OR v_nkeyatts <> 3
           OR v_natts <> 3
           OR v_key_cols IS DISTINCT FROM ARRAY['ma_san', 'ngay_dat', 'ma_khung_gio']
           OR v_pred IS DISTINCT FROM '((trang_thai_dat)::text IS DISTINCT FROM ''Da huy''::text)' THEN
            RAISE EXCEPTION 'Existing index %.uq_dat_san_active_slot does not match expected definition: %',
                v_existing_schema, v_existing_def
                USING ERRCODE = 'object_not_in_prerequisite_state';
        END IF;
        RETURN;
    END IF;

    SELECT COUNT(*)::INTEGER
    INTO v_conflict_count
    FROM (
        SELECT 1
        FROM dat_san
        WHERE trang_thai_dat IS DISTINCT FROM 'Da huy'
        GROUP BY ma_san, ngay_dat, ma_khung_gio
        HAVING COUNT(*) > 1
    ) all_conflicts;

    IF v_conflict_count > 0 THEN
        SELECT STRING_AGG(conflict_desc, '; ' ORDER BY conflict_desc)
        INTO v_conflict_sample
        FROM (
            SELECT ma_san || ' @ ' || ngay_dat || ' ' || ma_khung_gio
                   || ' (' || STRING_AGG(ma_dat_san, ', ' ORDER BY ma_dat_san) || ')' AS conflict_desc
            FROM dat_san
            WHERE trang_thai_dat IS DISTINCT FROM 'Da huy'
            GROUP BY ma_san, ngay_dat, ma_khung_gio
            HAVING COUNT(*) > 1
            ORDER BY ma_san, ngay_dat, ma_khung_gio
            LIMIT 10
        ) sample_conflicts;

        RAISE EXCEPTION 'Cannot create uq_dat_san_active_slot: found % conflicting active booking slot(s) (showing up to 10): %',
            v_conflict_count, v_conflict_sample
            USING ERRCODE = 'unique_violation';
    END IF;

    CREATE UNIQUE INDEX uq_dat_san_active_slot
    ON dat_san (ma_san, ngay_dat, ma_khung_gio)
    WHERE trang_thai_dat IS DISTINCT FROM 'Da huy';
END;
$$;

COMMIT;
