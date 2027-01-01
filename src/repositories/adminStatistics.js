const db = require('../config/database');
const { parseDateInput } = require('../utils/dateTime');
const { bookingDistribution } = require('../utils/reportingKpis');

// JSON would turn NUMERIC and BIGINT into JS numbers. Match pg's normal
// text decoding at the projection boundary only, keeping numeric sort keys.
const revenue = `
  COUNT(*)::text AS so_luot_dat,
  SUM(l.tong_tien_san)::text AS doanh_thu_tien_san,
  SUM(l.tong_tien_dich_vu)::text AS doanh_thu_dich_vu,
  SUM(l.tong_tien)::text AS tong_doanh_thu`;

const topCustomers = `
  SELECT (DENSE_RANK() OVER (ORDER BY s.spent DESC))::text AS xep_hang,
         s.ma_khach_hang, kh.ho_va_ten, s.spent::text AS tong_chi_tieu
  FROM spending s
  JOIN khach_hang kh USING (ma_khach_hang)
  ORDER BY s.spent DESC, s.ma_khach_hang
  LIMIT 10`;

// Start with all customers, including those with no recognized purchases.
// Spending thresholds mirror fn_phan_loai_khach_hang in migration 008.
const customerSegments = `
  SELECT CASE WHEN s.spent >= 2000000 THEN 'VIP'
              WHEN s.spent >= 500000 THEN 'Than thiet'
              ELSE 'Tiem nang' END AS phan_loai,
         COUNT(*)::integer AS customers
  FROM khach_hang kh
  LEFT JOIN spending s USING (ma_khach_hang)
  GROUP BY phan_loai
  ORDER BY phan_loai`;

const monthly = `
  SELECT date_trunc('month', l.ngay_dat::timestamp)::date AS thang, ${revenue}
  FROM ledger l
  WHERE l.financial_state = 'paid'
  GROUP BY thang
  ORDER BY thang DESC
  LIMIT 12`;

const areas = `
  SELECT kv.ma_khu_vuc, kv.ten_khu_vuc, kv.quan_huyen,
         COUNT(DISTINCT sb.ma_san)::text AS so_luong_san, ${revenue}
  FROM ledger l
  JOIN san_bong sb USING (ma_san)
  JOIN khu_vuc kv USING (ma_khu_vuc)
  WHERE l.financial_state = 'paid'
  GROUP BY kv.ma_khu_vuc, kv.ten_khu_vuc, kv.quan_huyen
  ORDER BY SUM(l.tong_tien) DESC NULLS LAST, kv.ma_khu_vuc
  LIMIT 10`;

const pitches = `
  SELECT sb.ma_san, sb.ten_san, sb.loai_san, sb.dia_chi, ${revenue}
  FROM ledger l
  JOIN san_bong sb USING (ma_san)
  WHERE l.financial_state = 'paid'
  GROUP BY sb.ma_san, sb.ten_san, sb.loai_san, sb.dia_chi
  ORDER BY SUM(l.tong_tien) DESC NULLS LAST, sb.ma_san
  LIMIT 10`;

// This is the only line-grain report. The current catalog price remains
// metadata; revenue comes exclusively from the original line amounts.
const services = `
  SELECT dv.ma_dich_vu, dv.ten_dv, dv.don_gia::text AS don_gia,
         SUM(ct.so_luong)::text AS tong_so_luong_ban,
         COUNT(DISTINCT ct.ma_dat_san)::text AS so_don_su_dung,
         SUM(ct.thanh_tien)::text AS doanh_thu_dich_vu
  FROM ledger l
  JOIN chi_tiet_dich_vu ct USING (ma_dat_san)
  JOIN dich_vu dv USING (ma_dich_vu)
  WHERE l.financial_state = 'paid'
  GROUP BY dv.ma_dich_vu, dv.ten_dv, dv.don_gia
  ORDER BY SUM(ct.thanh_tien) DESC NULLS LAST, dv.ma_dich_vu
  LIMIT 10`;

// Only closed SQL fragments above are interpolated. ARRAY preserves the
// order and limit of each subquery and returns [] even for an empty report.
const reportRows = query => `ARRAY(SELECT row_to_json(r) FROM (${query}) r)`;

// One statement snapshot. Keep all bookings, even missing invoices and
// cancellations, until each aggregate applies its own eligibility rules.
const details = {
  all: 'TRUE', paid: "financial_state = 'paid'", unpaid: "financial_state = 'unpaid'",
  cancelled: "trang_thai_dat = 'Da huy'", confirmed: "trang_thai_dat = 'Da xac nhan'",
  pending: "trang_thai_dat = 'Cho xac nhan'",
};

function reportQuery(ownerId, period = {}) {
  const { basis, detail } = period;
  const cash = basis === 'paid';
  // Only the collection calendar needs a second consumer of scoped rows:
  // count missing timestamps outside the range without repeating reconciliation.
  const directory = ownerId ? 'WHERE ma_chu_san = $3' : '';
  const demand = ownerId && !cash ? reportRows(`
    SELECT kg.ma_khung_gio, to_char(kg.gio_bat_dau, 'HH24:MI') AS starts,
           to_char(kg.gio_ket_thuc, 'HH24:MI') AS ends, COUNT(*)::int AS bookings
    FROM ledger JOIN dat_san ds USING (ma_dat_san)
    JOIN khung_gio kg USING (ma_khung_gio)
    GROUP BY kg.ma_khung_gio ORDER BY kg.gio_bat_dau, kg.gio_ket_thuc, kg.ma_khung_gio`) : 'ARRAY[]::json[]';
  const extra = basis ? `
    ${demand} AS demand,
    ${reportRows(`SELECT ma_san, ten_san FROM san_bong ${directory} ORDER BY ten_san, ma_san`)} AS options,
    COUNT(*) FILTER (WHERE financial_state = 'paid')::int AS paid,
    COUNT(*) FILTER (WHERE financial_state = 'unpaid')::int AS unpaid,
    SUM(tong_tien) FILTER (WHERE financial_state = 'paid')::text AS income,
    SUM(tong_tien_san) FILTER (WHERE financial_state = 'paid')::text AS rent,
    SUM(tong_tien_dich_vu) FILTER (WHERE financial_state = 'paid')::text AS extras,
    SUM(tong_tien) FILTER (WHERE financial_state = 'unpaid')::text AS debt,
    ${cash ? "(SELECT COUNT(*)::int FROM scoped WHERE financial_state = 'paid' AND paid_day IS NULL)"
      : "COUNT(*) FILTER (WHERE financial_state = 'paid' AND paid_day IS NULL)::int"} AS undated,
    ${detail ? reportRows(`
      SELECT ma_dat_san, ma_san, played::text, paid_day::text, financial_state,
             CASE WHEN financial_state IN ('paid','unpaid') THEN tong_tien::text END AS amount
      FROM ledger WHERE ${details[detail]}
      ORDER BY ngay_dat DESC, ma_dat_san LIMIT 12 OFFSET $${ownerId ? 5 : 4}`) : 'ARRAY[]::json[]'} AS records,` : '';
  return `WITH ${basis ? `scoped AS ${cash ? "" : "NOT "}MATERIALIZED (
    SELECT f.ma_dat_san, f.ma_san, f.ma_khach_hang, f.trang_thai_dat,
           f.tong_tien_san, f.tong_tien_dich_vu, f.tong_tien, f.financial_state, f.ngay_dat AS played,
           (f.thoi_diem_thanh_toan AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS paid_day
    FROM v_doi_soat_hoa_don f
    WHERE (${ownerId ? '$4' : '$3'}::text IS NULL OR f.ma_san = ${ownerId ? '$4' : '$3'})
      ${ownerId ? 'AND f.ma_san IN (SELECT ma_san FROM san_bong WHERE ma_chu_san = $3)' : ''}
  ),` : ''} ledger AS MATERIALIZED (
    SELECT ma_dat_san, ma_san, ma_khach_hang, trang_thai_dat,
           tong_tien_san, tong_tien_dich_vu, tong_tien, financial_state,
           ${basis ? `played, paid_day, ${cash ? 'paid_day' : 'played'} AS ngay_dat
    FROM scoped WHERE ${cash ? "financial_state = 'paid' AND paid_day" : 'played'} BETWEEN $1::date AND $2::date`
    : 'ngay_dat FROM v_doi_soat_hoa_don'}
  ), spending AS (
    SELECT ma_khach_hang, SUM(tong_tien) AS spent
    FROM ledger
    WHERE financial_state = 'paid'
    GROUP BY ma_khach_hang
  )
  SELECT ${ownerId ? 'ARRAY[]::json[]' : reportRows(topCustomers)} AS "topCustomers",
         ${ownerId ? 'ARRAY[]::json[]' : reportRows(customerSegments)} AS "customerSegments",
         ${reportRows(monthly)} AS monthly,
         ${ownerId ? 'ARRAY[]::json[]' : reportRows(areas)} AS areas,
         ${reportRows(pitches)} AS pitches,
         ${reportRows(services)} AS services,${extra}
         COUNT(*)::integer AS total,
         COUNT(*) FILTER (WHERE trang_thai_dat = 'Da xac nhan')::integer AS confirmed,
         COUNT(*) FILTER (WHERE trang_thai_dat = 'Cho xac nhan')::integer AS pending,
         COUNT(*) FILTER (WHERE trang_thai_dat = 'Da huy')::integer AS cancelled
  FROM ledger`;
}

async function snapshot(ownerId, period) {
  const params = [period.from || '-infinity', period.to || 'infinity'];
  if (ownerId) params.push(ownerId);
  params.push(period.pitch || null);
  if (period.detail) params.push((period.page - 1) * 12);
  const { rows } = await db.query(reportQuery(ownerId, period), params);
  return rows[0];
}

const statistics = reportQuery();

async function getStatistics() {
  const { rows: [row] } = await db.query(statistics);
  const { total, cancelled } = bookingDistribution(row);
  return {
    topCustomers: row.topCustomers,
    customerSegments: row.customerSegments,
    monthly: row.monthly.map(month => ({ ...month, thang: parseDateInput(month.thang) })),
    areas: row.areas,
    pitches: row.pitches,
    services: row.services,
    cancellation: {
      tong_so_don: total,
      so_don_huy: cancelled.count,
      ty_le_huy_phan_tram: cancelled.rate === null ? null : cancelled.rate.toFixed(2),
    },
  };
}

module.exports = { getStatistics, snapshot };
