const db = require('../config/database');
const { parseDateInput } = require('../utils/dateTime');

// Monetary arithmetic stays in PostgreSQL. Match the management dashboards
// to the playing-date portion of the period report.
const FINANCIAL_TOTALS = `
  COALESCE(SUM(tong_tien) FILTER (WHERE financial_state = 'paid'), 0) AS paid_revenue,
  COALESCE(SUM(tong_tien) FILTER (WHERE financial_state = 'unpaid'), 0) AS outstanding,
  COUNT(*) FILTER (WHERE financial_state = 'unpaid')::integer AS unpaid_count,
  COUNT(*) FILTER (WHERE financial_state NOT IN
    ('paid', 'unpaid', 'not_required', 'not_eligible'))::integer AS exceptions`;

// Internal read contract for management. Supply ownerId from the authorized
// session, or explicitly null for system-wide reporting. Both periods are [from, until).
async function getFinancialSummary({ ownerId, from, until }, executor = db) {
  if (ownerId !== null && (typeof ownerId !== 'string' || !ownerId.trim())) throw new TypeError('ownerId');
  if (!parseDateInput(from) || !parseDateInput(until) || from >= until) throw new RangeError('period');
  const { rows } = await executor.query(`
    WITH scoped AS (
      SELECT f.ngay_dat, f.financial_state, f.tong_tien, f.tien_san, f.thoi_diem_thanh_toan
      FROM v_doi_soat_hoa_don f
      JOIN san_bong sb ON sb.ma_san = f.ma_san
      WHERE ($1::text IS NULL OR sb.ma_chu_san = $1)
    ), playing AS (
      SELECT ${FINANCIAL_TOTALS},
        COALESCE(SUM(tong_tien) FILTER (WHERE financial_state IN ('paid','unpaid','not_eligible')), 0) AS booking_value,
        COALESCE(SUM(tong_tien) FILTER (WHERE financial_state IN ('paid','unpaid')), 0) AS confirmed_value,
        COALESCE(SUM(tong_tien) FILTER (WHERE financial_state = 'not_required'), 0) AS cancelled_payable,
        SUM(tien_san) FILTER (WHERE financial_state = 'not_required'
          AND tien_san BETWEEN 0.01 AND 9999999999.99) AS cancelled_known_pitch_value,
        COUNT(*) FILTER (WHERE financial_state = 'not_required'
          AND (tien_san BETWEEN 0.01 AND 9999999999.99) IS NOT TRUE)::integer AS cancelled_unknown_pitch_count,
        COUNT(*) FILTER (WHERE financial_state = 'not_required')::integer AS cancelled_count
      FROM scoped WHERE ngay_dat >= $2::date AND ngay_dat < $3::date
    ), recorded AS (
      SELECT COUNT(*)::integer AS all_paid,
        COUNT(thoi_diem_thanh_toan)::integer AS dated_paid,
        COUNT(*) FILTER (WHERE thoi_diem_thanh_toan IS NULL)::integer AS undated_paid,
        COALESCE(SUM(tong_tien) FILTER (WHERE thoi_diem_thanh_toan IS NULL), 0) AS undated_value,
        COALESCE(SUM(tong_tien) FILTER (
          WHERE thoi_diem_thanh_toan >= ($2::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
            AND thoi_diem_thanh_toan < ($3::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
        ), 0) AS payments_in_period
      FROM scoped WHERE financial_state = 'paid'
    )
    SELECT * FROM playing CROSS JOIN recorded`, [ownerId, from, until]);
  return rows[0];
}

module.exports = { FINANCIAL_TOTALS, getFinancialSummary };
