-- Part 08 manual integration checks. Run via npm run regression only.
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
SELECT COUNT(*) AS total_accounts FROM tai_khoan;
SELECT COUNT(*) AS total_pitches FROM san_bong;
SELECT * FROM fn_top_10_khach_hang_chi_tieu();
SELECT * FROM v_ty_le_huy_san;
SELECT * FROM v_doanh_thu_theo_thang ORDER BY thang DESC LIMIT 3;
ROLLBACK;
