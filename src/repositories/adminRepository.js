const db = require('../config/database');
const { bind, readPage } = require('./pagination');
const { FINANCIAL_TOTALS } = require('./reporting');
const { TOTALS_VALID } = require('./invoiceSql');

const ACCOUNT_FROM = `
  FROM tai_khoan tk
  LEFT JOIN khach_hang kh ON kh.ma_tai_khoan = tk.ma_tai_khoan
  LEFT JOIN chu_san cs ON cs.ma_tai_khoan = tk.ma_tai_khoan
`;

const accountSelect = (versioned = false) => `
  SELECT tk.ma_tai_khoan, tk.ten_dang_nhap, tk.vai_tro, tk.trang_thai,
         COALESCE(kh.ho_va_ten, cs.ho_va_ten, 'Quản trị viên') AS ho_va_ten,
         kh.ma_khach_hang, cs.ma_chu_san ${versioned ? ', tk.xmin::text AS revision' : ''}
  ${ACCOUNT_FROM}
`;
const ACCOUNT_SELECT = accountSelect();

// Keep the correlated price check in the projection, off the count and sort paths.
const BOOKING_FROM = `
  FROM dat_san ds
  JOIN san_bong sb ON sb.ma_san = ds.ma_san
  JOIN khach_hang kh ON kh.ma_khach_hang = ds.ma_khach_hang
  LEFT JOIN thanh_toan tt ON tt.ma_dat_san = ds.ma_dat_san
`;
const TRANSACTION_FIELDS = `
  ds.ma_dat_san, ds.ngay_dat, kg.gio_bat_dau, kg.gio_ket_thuc,
  kh.ho_va_ten AS ten_khach_hang, sb.ten_san, ds.trang_thai_dat,
  tt.ma_thanh_toan, tt.tong_tien_san, tt.tong_tien_dich_vu, tt.tong_tien,
  tt.trang_thai_thanh_toan, ${TOTALS_VALID}`;
const BOOKING_SELECT = `
  SELECT ${TRANSACTION_FIELDS}, ds.ma_khung_gio, ds.ma_khach_hang, ds.ma_san,
         sb.loai_san, sb.dia_chi, sb.ma_khu_vuc, kv.ten_khu_vuc, kv.quan_huyen,
         ds.tien_san, cs.ho_va_ten AS ten_chu_san
  ${BOOKING_FROM}
  JOIN khung_gio kg ON kg.ma_khung_gio = ds.ma_khung_gio
  JOIN khu_vuc kv ON kv.ma_khu_vuc = sb.ma_khu_vuc
  JOIN chu_san cs ON cs.ma_chu_san = sb.ma_chu_san
`;
const BOOKING_ORDER = 'ORDER BY ds.ngay_dat DESC, kg.gio_bat_dau DESC, ds.ma_dat_san DESC';

const INVOICE_SELECT = `
  SELECT ${TRANSACTION_FIELDS}
  FROM thanh_toan tt
  JOIN dat_san ds ON ds.ma_dat_san = tt.ma_dat_san
  JOIN khach_hang kh ON kh.ma_khach_hang = ds.ma_khach_hang
  JOIN san_bong sb ON sb.ma_san = ds.ma_san
  JOIN khung_gio kg ON kg.ma_khung_gio = ds.ma_khung_gio
`;
const INVOICE_ORDER = 'ORDER BY ds.ngay_dat DESC, tt.ma_thanh_toan DESC';

async function getDashboard() {
  // Reuse one reconciliation snapshot for totals, exceptions and the area ranking.
  const [stats, accountRoles, recentBookings, recentPayments] = await Promise.all([
    db.query(`
      WITH ledger AS MATERIALIZED (
        SELECT ma_dat_san, ma_san, ngay_dat, trang_thai_dat, financial_state,
               tong_tien, thoi_diem_thanh_toan
        FROM v_doi_soat_hoa_don
      )
      SELECT
        (SELECT COUNT(*)::INTEGER FROM tai_khoan) AS tong_tai_khoan,
        (SELECT COUNT(*)::INTEGER FROM tai_khoan WHERE trang_thai = 'Bi khoa') AS tai_khoan_bi_khoa,
        (SELECT COUNT(*)::INTEGER FROM san_bong) AS tong_san,
        (SELECT COUNT(*)::INTEGER FROM san_bong WHERE trang_thai = 'Hoat dong') AS san_hoat_dong,
        COUNT(*)::integer AS tong_don,
        COUNT(*) FILTER (WHERE trang_thai_dat = 'Cho xac nhan')::integer AS don_cho_xac_nhan,
        COUNT(*) FILTER (WHERE trang_thai_dat = 'Da xac nhan')::integer AS confirmed_count,
        COUNT(*) FILTER (WHERE trang_thai_dat = 'Da huy')::integer AS cancelled_count,
        COUNT(*) FILTER (WHERE financial_state = 'paid')::integer AS paid_count,
        COUNT(*) FILTER (WHERE financial_state = 'paid' AND thoi_diem_thanh_toan IS NULL)::integer AS undated_count,
        ARRAY(
          SELECT json_build_object('ma_dat_san', l.ma_dat_san, 'ten_san', sb.ten_san,
                                   'financial_state', l.financial_state)
          FROM ledger l JOIN san_bong sb USING (ma_san)
          WHERE l.financial_state NOT IN ('paid', 'unpaid', 'not_required', 'not_eligible')
          ORDER BY l.ngay_dat DESC, l.ma_dat_san DESC LIMIT 5
        ) AS review,
        ARRAY(
          SELECT json_build_object('areaId', kv.ma_khu_vuc, 'name', kv.ten_khu_vuc,
                                   'revenue', SUM(l.tong_tien)::text)
          FROM ledger l
          JOIN san_bong sb USING (ma_san)
          JOIN khu_vuc kv USING (ma_khu_vuc)
          WHERE l.financial_state = 'paid'
          GROUP BY kv.ma_khu_vuc, kv.ten_khu_vuc
          ORDER BY SUM(l.tong_tien) DESC, kv.ma_khu_vuc LIMIT 5
        ) AS revenue_areas,
        ${FINANCIAL_TOTALS}
      FROM ledger
    `),
    db.query(`SELECT vai_tro, COUNT(*)::INTEGER AS so_luong FROM tai_khoan GROUP BY vai_tro ORDER BY vai_tro`),
    db.query(`
      ${BOOKING_SELECT} ${BOOKING_ORDER} LIMIT 6
    `),
    db.query(`
      ${INVOICE_SELECT} ${INVOICE_ORDER} LIMIT 6
    `),
  ]);

  return {
    stats: stats.rows[0],
    accountRoles: accountRoles.rows,
    recentBookings: recentBookings.rows,
    recentPayments: recentPayments.rows,
  };
}

function whereClause(conditions) {
  return conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
}

async function findAccounts({ q, role, status, sort, limit, offset }) {
  const params = [];
  const conditions = [];
  if (q) {
    const raw = bind(params, q);
    const search = `NULLIF(public.fn_pitch_search(${raw}), '')`;
    conditions.push(`(strpos(lower(tk.ten_dang_nhap), lower(${raw})) > 0
      OR strpos(public.fn_pitch_search(COALESCE(kh.ho_va_ten, cs.ho_va_ten, 'Quản trị viên')), ${search}) > 0
      OR strpos(lower(tk.ma_tai_khoan), lower(${raw})) > 0)`);
  }
  if (role) conditions.push(`tk.vai_tro = ${bind(params, role)}`);
  if (status) conditions.push(`tk.trang_thai = ${bind(params, status)}`);

  const where = whereClause(conditions);
  const order = sort === 'username' ? 'lower(tk.ten_dang_nhap)' : sort === 'name' ? 'ho_va_ten'
    : "CASE tk.vai_tro WHEN 'Admin' THEN 0 WHEN 'Chu san' THEN 1 ELSE 2 END";
  return readPage(
    `SELECT COUNT(*)::INTEGER AS total ${ACCOUNT_FROM} ${where}`,
    `${ACCOUNT_SELECT} ${where}
     ORDER BY ${order}, tk.ma_tai_khoan`,
    params, limit, offset,
  );
}

async function findAccountById(accountId, versioned = false) {
  const result = await db.query(`${accountSelect(versioned)} WHERE tk.ma_tai_khoan=$1 LIMIT 1`, [accountId]);
  return result.rows[0] || null;
}

async function accountSummary(account) {
  if (account.vai_tro === 'Khach hang' && account.ma_khach_hang) {
    const { rows } = await db.query(`
      SELECT count(*)::int AS total, count(*) FILTER (WHERE trang_thai_dat='Da huy')::int AS cancelled
      FROM dat_san WHERE ma_khach_hang=$1`, [account.ma_khach_hang]);
    return rows[0];
  }
  if (account.vai_tro === 'Chu san' && account.ma_chu_san) {
    const { rows } = await db.query(`
      SELECT count(*)::int AS total, count(*) FILTER (WHERE trang_thai='Hoat dong')::int AS active
      FROM san_bong WHERE ma_chu_san=$1`, [account.ma_chu_san]);
    return rows[0];
  }
  return null;
}

async function ownerLockImpact(accountId, { limit, offset }) {
  const { rows } = await db.query(`
    WITH affected AS MATERIALIZED (
      SELECT ds.ma_dat_san, sb.ten_san, ds.ngay_dat, kg.gio_bat_dau, kg.gio_ket_thuc
      FROM chu_san cs
      JOIN san_bong sb USING (ma_chu_san)
      JOIN dat_san ds USING (ma_san)
      JOIN khung_gio kg USING (ma_khung_gio)
      WHERE cs.ma_tai_khoan = $1 AND ds.trang_thai_dat IS DISTINCT FROM 'Da huy'
        AND ds.ngay_dat + kg.gio_ket_thuc > statement_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh'
    )
    SELECT (SELECT count(*)::int FROM affected) AS total,
           ARRAY(SELECT ma_dat_san || ' · ' || ten_san || ' · ' || to_char(ngay_dat, 'DD/MM/YYYY')
                   || ' · ' || to_char(gio_bat_dau, 'HH24:MI') || ' – ' || to_char(gio_ket_thuc, 'HH24:MI')
                 FROM affected ORDER BY ngay_dat, gio_bat_dau, ma_dat_san LIMIT $2 OFFSET $3) AS bookings
  `, [accountId, limit, offset]);
  return rows[0];
}

async function updateAccountStatus({ accountId, status }, validateTarget) {
  return db.withTransaction(async (client) => {
    const current = await client.query(`${accountSelect(true)} WHERE tk.ma_tai_khoan=$1 FOR UPDATE OF tk`, [accountId]);
    if (!current.rowCount) {
      const error = new Error('Không tìm thấy tài khoản.');
      error.code = 'ACCOUNT_NOT_FOUND';
      throw error;
    }
    validateTarget(current.rows[0]);
    await client.query('UPDATE tai_khoan SET trang_thai=$2 WHERE ma_tai_khoan=$1', [accountId, status]);
    if (status === 'Bi khoa') {
      const sessionTable = await client.query("SELECT to_regclass('web_session') AS table_name");
      if (sessionTable.rows[0].table_name) {
        await client.query("DELETE FROM web_session WHERE sess->'user'->>'accountId' = $1", [accountId]);
      }
    }
    const updated = await client.query(`${ACCOUNT_SELECT} WHERE tk.ma_tai_khoan=$1`, [accountId]);
    return updated.rows[0];
  });
}

async function findAreas() {
  const result = await db.query(`
    SELECT kv.ma_khu_vuc, kv.ten_khu_vuc, kv.quan_huyen,
           COUNT(DISTINCT sb.ma_san)::INTEGER AS so_san,
           COUNT(ds.ma_dat_san)::INTEGER AS so_luot_dat
    FROM khu_vuc kv
    LEFT JOIN san_bong sb ON sb.ma_khu_vuc = kv.ma_khu_vuc
    LEFT JOIN dat_san ds ON ds.ma_san = sb.ma_san
    GROUP BY kv.ma_khu_vuc, kv.ten_khu_vuc, kv.quan_huyen
    ORDER BY kv.quan_huyen, kv.ten_khu_vuc
  `);
  return result.rows;
}

async function findAreaPage({ q, usage, sort, limit, offset }) {
  const params = [];
  const conditions = [];
  if (q) {
    const term = `NULLIF(public.fn_pitch_search(${bind(params, q)}), '')`;
    conditions.push(`(strpos(lower(kv.ma_khu_vuc), ${term}) > 0
      OR strpos(kv.ten_khu_vuc_search, ${term}) > 0 OR strpos(kv.quan_huyen_search, ${term}) > 0)`);
  }
  if (usage) conditions.push(`${usage === 'empty' ? 'NOT' : ''} EXISTS (
    SELECT 1 FROM san_bong sb WHERE sb.ma_khu_vuc=kv.ma_khu_vuc)`);
  const where = whereClause(conditions);
  const order = sort === 'name' ? 'kv.ten_khu_vuc' : sort === 'pitches' ? 'so_san DESC'
    : 'kv.quan_huyen, kv.ten_khu_vuc';
  return readPage(
    `SELECT count(*)::int AS total FROM khu_vuc kv ${where}`,
    `SELECT kv.ma_khu_vuc, kv.ten_khu_vuc, kv.quan_huyen, count(DISTINCT s.ma_san)::int AS so_san,
            count(ds.ma_dat_san)::int AS so_luot_dat
     FROM khu_vuc kv LEFT JOIN san_bong s USING (ma_khu_vuc)
     LEFT JOIN dat_san ds USING (ma_san)
     ${where} GROUP BY kv.ma_khu_vuc ORDER BY ${order}, kv.ma_khu_vuc`,
    params, limit, offset,
  );
}

async function findArea(areaId) {
  const { rows } = await db.query(`
    SELECT kv.ma_khu_vuc, kv.ten_khu_vuc, kv.quan_huyen, kv.xmin::text AS revision,
           (SELECT count(*)::int FROM san_bong WHERE ma_khu_vuc=kv.ma_khu_vuc) AS so_san
    FROM khu_vuc kv WHERE ma_khu_vuc=$1`, [areaId]);
  return rows[0];
}

async function createArea({ name, district }) {
  return db.withTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('area-id-generation'))");
    const next = await client.query(`SELECT COALESCE(MAX(NULLIF(regexp_replace(ma_khu_vuc, '\\D', '', 'g'), '')::INTEGER),0)+1 AS n FROM khu_vuc`);
    const areaId = `KV${String(next.rows[0].n).padStart(2, '0')}`;
    const result = await client.query('INSERT INTO khu_vuc(ma_khu_vuc, ten_khu_vuc, quan_huyen) VALUES($1,$2,$3) RETURNING ma_khu_vuc, ten_khu_vuc, quan_huyen', [areaId, name, district]);
    return result.rows[0];
  });
}

async function lockArea(client, areaId, revision) {
  const { rows: [row] } = await client.query(
    'SELECT ma_khu_vuc, ten_khu_vuc, quan_huyen, xmin::text AS revision FROM khu_vuc WHERE ma_khu_vuc=$1 FOR UPDATE',
    [areaId],
  );
  if (!row) throw Object.assign(new Error('Không tìm thấy khu vực.'), { code: 'AREA_NOT_FOUND' });
  if (revision !== undefined && revision !== row.revision) {
    throw Object.assign(new Error('Khu vực đã thay đổi. Hãy mở lại trước khi tiếp tục.'), { code: 'AREA_CHANGED' });
  }
  return { ma_khu_vuc: row.ma_khu_vuc, ten_khu_vuc: row.ten_khu_vuc, quan_huyen: row.quan_huyen };
}

async function updateArea({ areaId, name, district, revision }) {
  return db.withTransaction(async (client) => {
    await lockArea(client, areaId, revision);
    const result = await client.query('UPDATE khu_vuc SET ten_khu_vuc=$2, quan_huyen=$3 WHERE ma_khu_vuc=$1 RETURNING ma_khu_vuc, ten_khu_vuc, quan_huyen', [areaId, name, district]);
    return result.rows[0];
  });
}

async function deleteArea(areaId, revision) {
  return db.withTransaction(async (client) => {
    const locked = await lockArea(client, areaId, revision);
    const used = await client.query('SELECT COUNT(*)::INTEGER AS total FROM san_bong WHERE ma_khu_vuc=$1', [areaId]);
    if (Number(used.rows[0].total) > 0) {
      const error = new Error('Khu vực đang có sân bóng nên không thể xóa.'); error.code = 'AREA_IN_USE'; throw error;
    }
    await client.query('DELETE FROM khu_vuc WHERE ma_khu_vuc=$1', [areaId]);
    return locked;
  });
}

async function findPitches({ q, status, type, limit, offset }) {
  const params = [];
  const conditions = [];
  if (q) {
    const search = bind(params, `%${q}%`);
    conditions.push(`(sb.ma_san ILIKE ${search} OR sb.ten_san ILIKE ${search} OR cs.ho_va_ten ILIKE ${search})`);
  }
  if (status) conditions.push(`sb.trang_thai = ${bind(params, status)}`);
  if (type) conditions.push(`sb.loai_san = ${bind(params, type)}`);

  const from = 'FROM san_bong sb JOIN chu_san cs ON cs.ma_chu_san = sb.ma_chu_san';
  const where = whereClause(conditions);
  return readPage(
    `SELECT COUNT(*)::INTEGER AS total ${from} ${where}`,
    `SELECT sb.ma_san, sb.ten_san, sb.dia_chi, sb.loai_san, sb.gia_thue, sb.trang_thai,
            sb.ma_chu_san, sb.ma_khu_vuc, sb.image_url, cs.ho_va_ten AS ten_chu_san, kv.ten_khu_vuc, kv.quan_huyen,
            (SELECT COUNT(*)::INTEGER FROM dat_san ds WHERE ds.ma_san = sb.ma_san) AS so_luot_dat
     ${from}
     JOIN khu_vuc kv ON kv.ma_khu_vuc = sb.ma_khu_vuc
     ${where}
     ORDER BY sb.ma_san`,
    params, limit, offset,
  );
}

async function findBookings({ q, bookingStatus, paymentStatus, limit, offset }) {
  const params = [];
  const conditions = [];
  if (q) {
    const search = bind(params, `%${q}%`);
    conditions.push(`(ds.ma_dat_san ILIKE ${search} OR kh.ho_va_ten ILIKE ${search} OR sb.ten_san ILIKE ${search})`);
  }
  if (bookingStatus) conditions.push(`ds.trang_thai_dat = ${bind(params, bookingStatus)}`);
  if (paymentStatus) conditions.push(`tt.trang_thai_thanh_toan = ${bind(params, paymentStatus)}`);

  const where = whereClause(conditions);
  return readPage(
    `SELECT COUNT(*)::INTEGER AS total ${BOOKING_FROM} ${where}`,
    `${BOOKING_SELECT} ${where} ${BOOKING_ORDER}`,
    params, limit, offset,
  );
}

async function findInvoices({ status, limit, offset }) {
  const params = [];
  const where = status ? `WHERE tt.trang_thai_thanh_toan = ${bind(params, status)}` : '';
  return readPage(
    `SELECT COUNT(*)::INTEGER AS total FROM thanh_toan tt ${where}`,
    `${INVOICE_SELECT} ${where} ${INVOICE_ORDER}`,
    params, limit, offset,
  );
}

async function getStatistics() {
  const [topCustomers, customerSegments, monthly, areas, pitches, services, cancellation] = await Promise.all([
    db.query('SELECT xep_hang, ma_khach_hang, ho_va_ten, tong_chi_tieu FROM fn_top_10_khach_hang_chi_tieu()'),
    db.query('SELECT phan_loai, COUNT(*)::integer AS customers FROM fn_phan_loai_khach_hang() GROUP BY phan_loai'),
    db.query('SELECT * FROM v_doanh_thu_theo_thang ORDER BY thang DESC LIMIT 12'),
    db.query('SELECT * FROM v_doanh_thu_theo_khu_vuc ORDER BY tong_doanh_thu DESC NULLS LAST, ma_khu_vuc LIMIT 10'),
    db.query('SELECT * FROM v_doanh_thu_theo_san ORDER BY tong_doanh_thu DESC NULLS LAST, ma_san LIMIT 10'),
    db.query('SELECT * FROM v_dich_vu_ban_chay ORDER BY doanh_thu_dich_vu DESC NULLS LAST, ma_dich_vu LIMIT 10'),
    db.query(`SELECT COUNT(*)::INTEGER AS tong_so_don, COUNT(*) FILTER (WHERE trang_thai_dat='Da huy')::INTEGER AS so_don_huy, CASE WHEN COUNT(*)=0 THEN 0 ELSE ROUND(COUNT(*) FILTER (WHERE trang_thai_dat='Da huy')::NUMERIC*100/COUNT(*),2) END AS ty_le_huy_phan_tram FROM dat_san`),
  ]);
  return { topCustomers:topCustomers.rows, customerSegments:customerSegments.rows, monthly:monthly.rows, areas:areas.rows, pitches:pitches.rows, services:services.rows, cancellation:cancellation.rows[0] || {} };
}

module.exports = {
  healthCheck: db.healthCheck, getDashboard,
  findAccounts, findAccountById, accountSummary, ownerLockImpact, updateAccountStatus,
  findAreas, findArea, findAreaPage, createArea, updateArea, deleteArea,
  findPitches, findBookings, findInvoices, getStatistics,
};
