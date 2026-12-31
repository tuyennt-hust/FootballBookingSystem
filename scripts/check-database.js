const { pool, close } = require('../src/config/database');

// Public contract, independent of the target database. First column is the PK
// except for the two-column service detail key.
const tables = {
  tai_khoan: 'ma_tai_khoan ten_dang_nhap mat_khau vai_tro trang_thai',
  khach_hang: 'ma_khach_hang ho_va_ten sdt ma_tai_khoan',
  chu_san: 'ma_chu_san ho_va_ten sdt ma_tai_khoan',
  khu_vuc: 'ma_khu_vuc ten_khu_vuc quan_huyen ten_khu_vuc_search quan_huyen_search',
  khung_gio: 'ma_khung_gio gio_bat_dau gio_ket_thuc la_gio_diem',
  dich_vu: 'ma_dich_vu ten_dv don_gia',
  san_bong: 'ma_san ten_san dia_chi loai_san gia_thue trang_thai ma_chu_san ma_khu_vuc image_url ten_san_search dia_chi_search',
  dat_san: 'ma_dat_san ngay_dat trang_thai_dat tien_san ma_san ma_khach_hang ma_khung_gio thoi_diem_tao thoi_diem_xac_nhan thoi_diem_huy',
  thanh_toan: 'ma_thanh_toan tong_tien_san tong_tien_dich_vu tong_tien trang_thai_thanh_toan ma_dat_san thoi_diem_thanh_toan',
  chi_tiet_dich_vu: 'ma_dat_san ma_dich_vu so_luong don_gia thanh_tien',
};
const views = [
  'v_doi_soat_hoa_don',
  'v_lich_dat_san_chi_tiet', 'v_doanh_thu_theo_san', 'v_doanh_thu_theo_ngay',
  'v_doanh_thu_theo_ngay_tung_san', 'v_doanh_thu_theo_thang', 'v_doanh_thu_theo_khu_vuc',
  'v_khung_gio_duoc_dat_nhieu', 'v_dich_vu_ban_chay', 'v_san_it_dat', 'v_don_chua_thanh_toan',
  'v_don_bi_huy', 'v_ty_le_huy_san', 'v_chi_tiet_hoa_don', 'v_trang_thai_san_hien_tai',
];
const functions = {
  'fn_pitch_search(text)': 'text',
  'fn_sync_khach_hang_seq()': 'bigint',
  'fn_dang_ky_khach_hang(varchar,varchar,varchar,varchar)': 'text',
  'fn_dang_nhap(varchar,varchar)': 'setof record',
  'fn_cap_nhat_sdt_khach_hang(varchar,varchar)': 'text',
  'fn_doi_mat_khau_tai_khoan(varchar,varchar,varchar)': 'text',
  'fn_lich_su_dat_san(varchar)': 'setof record',
  'fn_top_10_khach_hang_chi_tieu()': 'setof record',
  'fn_phan_loai_khach_hang()': 'setof record',
  'fn_them_san_bong(varchar,varchar,varchar,varchar,numeric,varchar,varchar)': 'text',
  'fn_xoa_san_bong(varchar)': 'text',
  'fn_dat_san_bong(varchar,varchar,varchar,varchar,date)': 'text',
  'fn_huy_don_dat_san(varchar)': 'text',
  'fn_xac_nhan_don_dat_san(varchar)': 'text',
  'fn_owner_booking_state(varchar,boolean,timestamp,timestamp,timestamp)': 'text',
  'fn_them_dich_vu_cho_don(varchar,varchar,integer)': 'text',
  'fn_thanh_toan_hoa_don(varchar)': 'text',
};
// pg_trigger.tgtype bits: row 1, before 2, insert 4, delete 8, update 16.
const triggers = {
  thoi_diem_dat_san: ['dat_san', 23],
  thoi_diem_thanh_toan: ['thanh_toan', 23],
  kiem_tra_trung_lich: ['dat_san', 23],
  tinh_tien_san: ['dat_san', 7],
  tao_hoa_don: ['dat_san', 5],
  tinh_tien_chi_tiet_dich_vu: ['chi_tiet_dich_vu', 23],
  cap_nhat_tien_dich_vu: ['chi_tiet_dich_vu', 29],
};

function requireObject(valid, name) {
  if (!valid) throw new Error('Missing or incompatible public.' + name);
}

async function catalog(db) {
  const { rows } = await db.query(`
    SELECT c.relname, c.relkind, a.attname, a.attnotnull, a.attgenerated,
           a.atttypid = 'timestamptz'::regtype AND a.atttypmod = -1 AND NOT a.atthasdef
             AND NOT a.attnotnull AS event_time
    FROM pg_class c LEFT JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
    WHERE c.relnamespace='public'::regnamespace AND c.relname=ANY($1::text[])`,
  [[...Object.keys(tables), ...views, 'seq_khach_hang_id']]);
  for (const view of views) requireObject(rows.some(r => r.relname === view && r.relkind === 'v'), view);
  requireObject(rows.some(r => r.relname === 'seq_khach_hang_id' && r.relkind === 'S'), 'seq_khach_hang_id');

  const keys = await db.query(`
    SELECT c.relname, k.contype, f.relname AS target, b.attname AS ref,
      ARRAY(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY x(num,pos)
            JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=x.num ORDER BY pos) AS cols
    FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
    JOIN pg_index i ON i.indexrelid=k.conindid AND i.indisvalid AND i.indisready AND i.indisunique
    LEFT JOIN pg_class f ON f.oid=k.confrelid AND f.relnamespace='public'::regnamespace
    LEFT JOIN pg_attribute b ON b.attrelid=f.oid AND b.attnum=k.confkey[1]
    WHERE c.relnamespace='public'::regnamespace AND k.convalidated AND k.contype IN ('p','u','f')`);
  function key(table, type, columns, target = null) {
    requireObject(keys.rows.some(k => k.relname === table && k.contype === type &&
      k.cols.join(' ') === columns && k.target === target && (!target || k.ref === columns)),
    table + ' ' + type + '(' + columns + ')' + (target ? ' -> ' + target : ''));
  }
  for (const [table, names] of Object.entries(tables)) {
    const columns = names.split(' ');
    for (const name of columns) {
      requireObject(rows.some(r => r.relname === table && r.relkind === 'r' && r.attname === name &&
        (!name.endsWith('_search') || r.attgenerated === 's') &&
        (!name.startsWith('thoi_diem_') || r.event_time) &&
        (table !== 'dat_san' || !['ma_san','ngay_dat','ma_khung_gio'].includes(name) || r.attnotnull)),
      table + '.' + name);
    }
    key(table, 'p', table === 'chi_tiet_dich_vu' ? 'ma_dat_san ma_dich_vu don_gia' : columns[0]);
  }
  key('tai_khoan','u','ten_dang_nhap');
  key('thanh_toan','u','ma_dat_san');
  for (const table of ['khach_hang','chu_san']) key(table,'u','ma_tai_khoan');
  for (const [table, targets] of Object.entries({
    khach_hang: ['tai_khoan'], chu_san: ['tai_khoan'], san_bong: ['chu_san','khu_vuc'],
    dat_san: ['san_bong','khach_hang','khung_gio'], thanh_toan: ['dat_san'],
    chi_tiet_dich_vu: ['dat_san','dich_vu'],
  })) {
    for (const target of targets) key(table,'f',tables[target].split(' ')[0],target);
  }
  for (const [signature, result] of Object.entries(functions)) {
    const found = await db.query(`
      SELECT 1 FROM pg_proc WHERE oid=to_regprocedure($1) AND prokind='f'
        AND proretset=$2 AND prorettype=to_regtype($3)`,
    ['public.' + signature, result.startsWith('setof '), result.replace('setof ', '')]);
    requireObject(found.rowCount, signature + ' -> ' + result);
  }
  for (const [suffix, [table, type]] of Object.entries(triggers)) {
    const found = await db.query(`
      SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
      WHERE t.tgrelid=to_regclass($1) AND t.tgname=$2 AND t.tgtype=$3
        AND NOT t.tgisinternal AND t.tgenabled IN ('O','A') AND t.tgqual IS NULL
        AND t.tgattr=''::int2vector AND p.oid=to_regprocedure($4) AND p.prorettype='trigger'::regtype`,
    ['public.' + table, 'tg_' + suffix, type, 'public.trg_' + suffix + '()']);
    requireObject(found.rowCount, table + '.tg_' + suffix + ' -> trg_' + suffix);
  }
  console.log(`[DB CHECK] 10 tables, ${views.length} views, ${Object.keys(functions).length} functions, ${Object.keys(triggers).length} trigger bindings, PK/FK/unique keys: OK`);
}

async function assertZero(db, label, sql) {
  const result = await db.query(sql);
  const count = Number(result.rows[0].total || 0);
  if (count !== 0) throw new Error(`${label}: phát hiện ${count} bản ghi vi phạm`);
  console.log(`[DB CHECK] ${label}: OK`);
}

async function checkSequence(db) {
  // Same contract as migration 002. Never allocate or synchronize in db:check.
  const shape = await db.query(`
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
          AND d.refobjid=s.seqrelid AND d.classid='pg_attrdef'::regclass)`);
  requireObject(shape.rowCount, 'seq_khach_hang_id (check migration 002 properties, ownership and defaults)');
  const { rows: [state] } = await db.query(`
    WITH ids AS (
      SELECT max(substring(ma_khach_hang FROM '^KH([0-9]+)$')::numeric) AS n FROM khach_hang
      UNION ALL
      SELECT max(substring(ma_tai_khoan FROM '^TK_KH([0-9]+)$')::numeric) FROM tai_khoan
    )
    SELECT last_value + is_called::int AS candidate, coalesce((SELECT max(n) FROM ids),0) AS watermark
    FROM public.seq_khach_hang_id`);
  if (BigInt(state.candidate) > 999999999999999n || BigInt(state.watermark) >= 999999999999999n) {
    throw new Error('seq_khach_hang_id capacity exhausted or identifier too long');
  }
  if (BigInt(state.candidate) <= BigInt(state.watermark)) {
    throw new Error('seq_khach_hang_id behind existing IDs. Pause writes and review fn_sync_khach_hang_seq()');
  }
  console.log('[DB CHECK] seq_khach_hang_id: OK');
}

async function validate(db) {
  await catalog(db);
  await checkSequence(db);
  await assertZero(db, 'Không có slot hoạt động bị đặt trùng', `
    SELECT COUNT(*)::INTEGER AS total
    FROM (
      SELECT ma_san, ngay_dat, ma_khung_gio
      FROM dat_san
      WHERE trang_thai_dat IS DISTINCT FROM 'Da huy'
      GROUP BY ma_san, ngay_dat, ma_khung_gio
      HAVING COUNT(*) > 1
    ) duplicated
  `);
  const activeSlotIndex = await db.query(`
    SELECT am.amname,
           i.indisunique,
           i.indisvalid,
           i.indisready,
           i.indnkeyatts,
           i.indnatts,
           ARRAY[
             pg_get_indexdef(c.oid, 1, false),
             pg_get_indexdef(c.oid, 2, false),
             pg_get_indexdef(c.oid, 3, false)
           ] AS key_cols,
           pg_get_expr(i.indpred, i.indrelid) AS pred
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_am am ON am.oid = c.relam
    JOIN pg_index i ON i.indexrelid = c.oid
    JOIN pg_class t ON t.oid = i.indrelid
    WHERE t.oid = to_regclass('public.dat_san')
      AND n.nspname = 'public'
      AND c.relname = 'uq_dat_san_active_slot'
  `);
  const idx = activeSlotIndex.rows[0];
  if (
    activeSlotIndex.rowCount !== 1
    || idx.amname !== 'btree'
    || !idx.indisunique
    || !idx.indisvalid
    || !idx.indisready
    || idx.indnkeyatts !== 3
    || idx.indnatts !== 3
    || JSON.stringify(idx.key_cols) !== JSON.stringify(['ma_san', 'ngay_dat', 'ma_khung_gio'])
    || !/^\(*trang_thai_dat\)*(?:::text)? IS DISTINCT FROM 'Da huy'(?:::text)?\)*$/.test(idx.pred)
  ) {
    throw new Error('Partial unique index uq_dat_san_active_slot thiếu hoặc sai định nghĩa.');
  }
  console.log('[DB CHECK] Partial unique index uq_dat_san_active_slot: OK');
  await assertZero(db, 'Mỗi đơn đều có đúng một hóa đơn', `
    SELECT COUNT(*)::INTEGER AS total
    FROM dat_san ds
    LEFT JOIN thanh_toan tt ON tt.ma_dat_san = ds.ma_dat_san
    WHERE tt.ma_dat_san IS NULL
  `);
  await assertZero(db, 'Tổng hóa đơn khớp tiền sân + dịch vụ', `
    SELECT COUNT(*)::INTEGER AS total
    FROM thanh_toan
    WHERE ABS(tong_tien - (tong_tien_san + tong_tien_dich_vu)) > 0.01
  `);
  await assertZero(db, 'Không có chi tiết dịch vụ sai thành tiền', `
    SELECT COUNT(*)::INTEGER AS total
    FROM chi_tiet_dich_vu
    WHERE ABS(thanh_tien - (so_luong * don_gia)) > 0.01
  `);

  const counts = await db.query(`
    SELECT
      (SELECT COUNT(*) FROM san_bong) AS pitches,
      (SELECT COUNT(*) FROM dat_san) AS bookings,
      (SELECT COUNT(*) FROM thanh_toan WHERE trang_thai_thanh_toan='Da thanh toan') AS paid_invoices
  `);
  console.log(`[DB CHECK] Dữ liệu: ${counts.rows[0].pitches} sân, ${counts.rows[0].bookings} đơn, ${counts.rows[0].paid_invoices} hóa đơn đã thanh toán.`);
  console.log('[DB CHECK] Tất cả kiểm tra database đạt.');
}

async function main() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query('SET LOCAL search_path = pg_catalog, public');
    await validate(client);
  } finally {
    client.release(true);
  }
}

main().catch(error => {
  console.error('[DB CHECK]', error.code ? 'Database error ' + error.code : error.message);
  process.exitCode = 1;
}).finally(() => close().catch(() => {}));
