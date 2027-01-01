const db = require('../config/database');
const { FINANCIAL_TOTALS } = require('./reporting');
const { OPERATIONAL_PITCH } = require('./operationalPitch');

// One snapshot for pitch status, operating hours and actual occupancy. Transfer
// only the day's reservations, not a Cartesian product of pitches and slots.
async function readDay(ownerId, date, clock, pitch = '') {
  const { rows } = await db.query(`
    WITH pitches AS (
      SELECT sb.ma_san, sb.ten_san, sb.trang_thai, (${OPERATIONAL_PITCH}) AS operational
      FROM san_bong sb
      WHERE sb.ma_chu_san = $1
    ), slots AS (
      SELECT ma_khung_gio, la_gio_diem, to_char(gio_bat_dau, 'HH24:MI') AS start,
             to_char(gio_ket_thuc, 'HH24:MI') AS finish,
             CASE WHEN $2::date + gio_ket_thuc <= $3::timestamp THEN 'past'
                  WHEN $2::date + gio_bat_dau <= $3::timestamp THEN 'current'
                  ELSE 'future' END AS stage
      FROM khung_gio
    ), bookings AS (
      SELECT ds.ma_dat_san, ds.ma_san, ds.ma_khung_gio, kh.ho_va_ten AS customer,
             fn_owner_booking_state(ds.trang_thai_dat, p.operational,
               ds.ngay_dat + kg.gio_bat_dau, ds.ngay_dat + kg.gio_ket_thuc, $3::timestamp) AS state
      FROM dat_san ds
      JOIN pitches p ON p.ma_san = ds.ma_san
      JOIN khung_gio kg ON kg.ma_khung_gio = ds.ma_khung_gio
      JOIN khach_hang kh ON kh.ma_khach_hang = ds.ma_khach_hang
      WHERE ds.ngay_dat = $2::date AND ds.trang_thai_dat IS DISTINCT FROM 'Da huy'
        AND ($4::text = '' OR ds.ma_san = $4)
    )
    SELECT ARRAY(SELECT row_to_json(p) FROM pitches p ORDER BY ma_san) AS pitches,
           ARRAY(SELECT row_to_json(s) FROM slots s ORDER BY s.start, ma_khung_gio) AS slots,
           ARRAY(SELECT row_to_json(b) FROM bookings b) AS bookings
  `, [ownerId, date, clock, pitch]);
  return rows[0];
}

async function readFinancialDay(ownerId, date) {
  const { rows } = await db.query(`
    SELECT ${FINANCIAL_TOTALS},
      count(*) FILTER (WHERE f.trang_thai_dat IN ('Cho xac nhan', 'Da xac nhan'))::int AS valid
    FROM v_doi_soat_hoa_don f
    JOIN san_bong sb ON sb.ma_san = f.ma_san
    WHERE sb.ma_chu_san = $1 AND f.ngay_dat = $2::date
  `, [ownerId, date]);
  return rows[0];
}

async function readPending(ownerId, clock) {
  const { rows } = await db.query(`
    SELECT ds.ma_dat_san, sb.ten_san, kh.ho_va_ten AS customer,
           to_char(ds.ngay_dat, 'DD/MM/YYYY') AS day,
           to_char(kg.gio_bat_dau, 'HH24:MI') AS start,
           to_char(kg.gio_ket_thuc, 'HH24:MI') AS finish,
           ds.ngay_dat + kg.gio_bat_dau <= $2::timestamp + interval '60 minutes' AS soon,
           (count(*) OVER ())::int AS total
    FROM dat_san ds
    JOIN san_bong sb ON sb.ma_san = ds.ma_san
    JOIN khung_gio kg ON kg.ma_khung_gio = ds.ma_khung_gio
    JOIN khach_hang kh ON kh.ma_khach_hang = ds.ma_khach_hang
    WHERE sb.ma_chu_san = $1 AND ds.ngay_dat >= $2::timestamp::date
      AND fn_owner_booking_state(ds.trang_thai_dat, ${OPERATIONAL_PITCH},
        ds.ngay_dat + kg.gio_bat_dau, ds.ngay_dat + kg.gio_ket_thuc, $2::timestamp) = 'pending'
    ORDER BY ds.ngay_dat, kg.gio_bat_dau, ds.ma_dat_san
    LIMIT 5
  `, [ownerId, clock]);
  return rows;
}

module.exports = { readDay, readFinancialDay, readPending };
