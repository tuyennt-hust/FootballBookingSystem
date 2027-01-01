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
const statistics = `
  WITH ledger AS MATERIALIZED (
    SELECT ma_dat_san, ma_san, ma_khach_hang, ngay_dat, trang_thai_dat,
           tong_tien_san, tong_tien_dich_vu, tong_tien, financial_state
    FROM v_doi_soat_hoa_don
  ), spending AS (
    SELECT ma_khach_hang, SUM(tong_tien) AS spent
    FROM ledger
    WHERE financial_state = 'paid'
    GROUP BY ma_khach_hang
  )
  SELECT ${reportRows(topCustomers)} AS "topCustomers",
         ${reportRows(customerSegments)} AS "customerSegments",
         ${reportRows(monthly)} AS monthly,
         ${reportRows(areas)} AS areas,
         ${reportRows(pitches)} AS pitches,
         ${reportRows(services)} AS services,
         COUNT(*)::integer AS total,
         COUNT(*) FILTER (WHERE trang_thai_dat = 'Da xac nhan')::integer AS confirmed,
         COUNT(*) FILTER (WHERE trang_thai_dat = 'Cho xac nhan')::integer AS pending,
         COUNT(*) FILTER (WHERE trang_thai_dat = 'Da huy')::integer AS cancelled
  FROM ledger`;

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

module.exports = { getStatistics };
