const db = require('../config/database');
const { bind } = require('./pagination');
const { INVOICE_FIELDS, BOOKING_FROM } = require('./invoiceSql');
const { getStatusFilterValue } = require('../utils/booking');

// One snapshot. Order and count narrow rows first, then validate historical
// invoice lines only for the selected bookings, including a possible feature.
async function historyRows({ customerId, filters, now, page, limit }) {
  const values = [customerId, now, page, limit];
  const conditions = ['ds.ma_khach_hang = $1'];
  const status = getStatusFilterValue(filters.status);
  if (status) conditions.push(`ds.trang_thai_dat = ${bind(values, status)}`);
  if (filters.from) conditions.push(`ds.ngay_dat >= ${bind(values, filters.from)}`);
  if (filters.to) conditions.push(`ds.ngay_dat <= ${bind(values, filters.to)}`);
  if (filters.q) {
    const term = `NULLIF(public.fn_pitch_search(${bind(values, filters.q)}), '')`;
    conditions.push(`(strpos(sb.ten_san_search, ${term}) > 0 OR strpos(lower(ds.ma_dat_san), ${term}) > 0)`);
  }
  if (filters.payment === 'missing') conditions.push('tt.ma_thanh_toan IS NULL');
  if (['paid', 'unpaid'].includes(filters.payment)) {
    const payment = filters.payment === 'paid' ? 'Da thanh toan' : 'Chua thanh toan';
    conditions.push(`tt.trang_thai_thanh_toan = ${bind(values, payment)}`);
  }

  const timeFilter = {
    all: '', upcoming: 'WHERE upcoming IS TRUE',
    past: "WHERE NOT upcoming AND trang_thai_dat IN ('Cho xac nhan', 'Da xac nhan')",
    cancelled: "WHERE trang_thai_dat = 'Da huy'",
  };
  // Use Phase 08F minute precision for schedule comparisons and the displayed time.
  const order = 'upcoming DESC, CASE WHEN upcoming THEN starts END, starts DESC, selected.ma_dat_san DESC';
  const { rows } = await db.query(`
    WITH schedule AS (
      SELECT ds.ma_dat_san, ds.trang_thai_dat, date_trunc('minute', ds.ngay_dat + kg.gio_bat_dau) AS starts,
        CASE ds.trang_thai_dat
          WHEN 'Da xac nhan' THEN date_trunc('minute', ds.ngay_dat + kg.gio_ket_thuc) > clock.local_now
          WHEN 'Cho xac nhan' THEN date_trunc('minute', ds.ngay_dat + kg.gio_bat_dau) > clock.local_now
          ELSE false
        END AS upcoming
      FROM dat_san ds
      JOIN khung_gio kg USING (ma_khung_gio)
      ${filters.q ? 'JOIN san_bong sb ON sb.ma_san = ds.ma_san' : ''}
      ${filters.payment !== 'all' ? 'LEFT JOIN thanh_toan tt ON tt.ma_dat_san = ds.ma_dat_san' : ''}
      CROSS JOIN (SELECT $2::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh' AS local_now) clock
      WHERE ${conditions.join(' AND ')}
    ), matches AS MATERIALIZED (
      SELECT ma_dat_san, starts, upcoming FROM schedule ${timeFilter[filters.time]}
    ), counts AS (
      SELECT count(*)::int AS total FROM matches
    ), selected AS (
      SELECT * FROM matches selected
      ORDER BY ${order} LIMIT $4::int
      OFFSET LEAST($3::bigint - 1, (SELECT GREATEST(total - 1, 0) / $4::int FROM counts)) * $4::int
    )
    ${INVOICE_FIELDS}, ds.tien_san, kg.la_gio_diem, sb.gia_thue,
      sb.trang_thai, sb.ma_chu_san, sb.ma_khu_vuc, counts.total
    ${BOOKING_FROM}
    JOIN selected ON selected.ma_dat_san = ds.ma_dat_san
    LEFT JOIN thanh_toan tt ON tt.ma_dat_san = ds.ma_dat_san
    CROSS JOIN counts
    WHERE ds.ma_khach_hang = $1
    ORDER BY ${order}
  `, values);
  return rows;
}

module.exports = { historyRows };
