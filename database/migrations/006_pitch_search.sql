-- After 005. Run as schema/table owner in a maintenance window.
-- Both ALTERs rewrite their tables on first application. Do not change
-- the function in place later without rebuilding the stored values.
BEGIN;
SET LOCAL search_path = pg_catalog, public;

DO $upgrade$
DECLARE
    previous_body text;
BEGIN
    SELECT pg_get_function_sqlbody(oid) INTO previous_body
    FROM pg_proc WHERE oid = to_regprocedure('public.fn_pitch_search(text)');
    IF FOUND AND previous_body IS NULL THEN
        RAISE EXCEPTION 'Unexpected existing pitch search function';
    END IF;

CREATE OR REPLACE FUNCTION public.fn_pitch_search(text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN btrim(regexp_replace(lower(translate(normalize($1, NFC),
    'áàảãạăắằẳẵặâấầẩẫậéèẻẽẹêếềểễệíìỉĩịóòỏõọôốồổỗộơớờởỡợúùủũụưứừửữựýỳỷỹỵđÁÀẢÃẠĂẮẰẲẴẶÂẤẦẨẪẬÉÈẺẼẸÊẾỀỂỄỆÍÌỈĨỊÓÒỎÕỌÔỐỒỔỖỘƠỚỜỞỠỢÚÙỦŨỤƯỨỪỬỮỰÝỲỶỸỴĐI',
    'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyydaaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyydi')), E'[[:space:]\u00a0\u202f]+', ' ', 'g'));

    IF previous_body IS NOT NULL AND previous_body IS DISTINCT FROM
        pg_get_function_sqlbody('public.fn_pitch_search(text)'::regprocedure) THEN
        RAISE EXCEPTION 'Incompatible pitch search function';
    END IF;
END
$upgrade$;

ALTER TABLE public.san_bong
    ADD COLUMN IF NOT EXISTS ten_san_search text GENERATED ALWAYS AS (public.fn_pitch_search(ten_san)) STORED,
    ADD COLUMN IF NOT EXISTS dia_chi_search text GENERATED ALWAYS AS (public.fn_pitch_search(dia_chi)) STORED;
ALTER TABLE public.khu_vuc
    ADD COLUMN IF NOT EXISTS ten_khu_vuc_search text GENERATED ALWAYS AS (public.fn_pitch_search(ten_khu_vuc)) STORED,
    ADD COLUMN IF NOT EXISTS quan_huyen_search text GENERATED ALWAYS AS (public.fn_pitch_search(quan_huyen)) STORED;

-- IF NOT EXISTS alone would silently accept an ordinary or unrelated column.
DO $validate$
BEGIN
    IF (SELECT count(*)
        FROM (VALUES ('san_bong', 'ten_san'), ('san_bong', 'dia_chi'),
                     ('khu_vuc', 'ten_khu_vuc'), ('khu_vuc', 'quan_huyen')) AS expected(tbl, src)
        JOIN pg_attribute a ON a.attrelid = ('public.' || tbl)::regclass
            AND a.attname = src || '_search'
        JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attgenerated = 's' AND a.atttypid = 'text'::regtype
          AND pg_get_expr(d.adbin, d.adrelid) = format('fn_pitch_search((%I)::text)', src)
    ) <> 4 THEN
        RAISE EXCEPTION 'Incompatible stored pitch search columns';
    END IF;
END
$validate$;
COMMIT;
