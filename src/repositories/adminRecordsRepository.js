const db = require('../config/database');
const { bind } = require('./pagination');
const { OPERATIONAL_PITCH } = require('./operationalPitch');

const now = "(statement_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')";
const start = '(ds.ngay_dat + kg.gio_bat_dau)';
const end = '(ds.ngay_dat + kg.gio_ket_thuc)';
const live = `${start} <= ${now} AND ${now} < ${end}`;
const state = `fn_owner_booking_state(ds.trang_thai_dat, ${OPERATIONAL_PITCH}, ${start}, ${end}, ${now})`;

const pitchFrom = `FROM san_bong sb
  JOIN chu_san cs ON cs.ma_chu_san = sb.ma_chu_san
  JOIN khu_vuc kv ON kv.ma_khu_vuc = sb.ma_khu_vuc`;
const bookingFrom = `${pitchFrom}
  JOIN dat_san ds ON ds.ma_san = sb.ma_san
  JOIN khung_gio kg ON kg.ma_khung_gio = ds.ma_khung_gio
  JOIN khach_hang kh ON kh.ma_khach_hang = ds.ma_khach_hang`;
const pitchFields = `
  sb.ma_san, sb.ten_san, sb.ma_chu_san, sb.ma_khu_vuc, sb.dia_chi, sb.loai_san,
  cs.ho_va_ten AS ten_chu_san, kv.ten_khu_vuc, kv.quan_huyen`;
const pitchDetails = `${pitchFields},
  cs.ma_tai_khoan, sb.gia_thue::text, sb.trang_thai, sb.image_url,
  (${OPERATIONAL_PITCH}) AS operational,
  (SELECT COUNT(*)::int FROM dat_san ds WHERE ds.ma_san = sb.ma_san) AS so_luot_dat`;
const bookingFields = `${pitchFields},
  ds.ma_dat_san, ds.trang_thai_dat, kh.ho_va_ten AS ten_khach_hang,
  to_char(ds.ngay_dat, 'DD/MM/YYYY') AS day,
  to_char(kg.gio_bat_dau, 'HH24:MI') AS start_time, to_char(kg.gio_ket_thuc, 'HH24:MI') AS end_time,
  (${live}) AS live, ${end} <= ${now} AS past, ${state} AS state,
  tt.ma_thanh_toan, tt.trang_thai_thanh_toan, tt.thoi_diem_thanh_toan,
  tt.tong_tien_san::text, tt.tong_tien_dich_vu::text, tt.tong_tien::text`;
const detailFields = `
  ds.tien_san::text, ds.thoi_diem_tao, ds.thoi_diem_xac_nhan, ds.thoi_diem_huy,
  ARRAY(
    SELECT json_build_object('name', dv.ten_dv, 'quantity', ct.so_luong,
      'price', ct.don_gia::text, 'subtotal', ct.thanh_tien::text)
    FROM chi_tiet_dich_vu ct JOIN dich_vu dv ON dv.ma_dich_vu = ct.ma_dich_vu
    WHERE ct.ma_dat_san = ds.ma_dat_san ORDER BY dv.ten_dv, ct.ma_dich_vu, ct.don_gia
  ) AS services`;

function filterSql(isPitch, filters, params) {
  const where = [];
  const equal = (column, value) => {
    if (value) where.push(`${column} = ${bind(params, value)}`);
  };
  equal('sb.ma_chu_san', filters.owner);
  equal('sb.ma_khu_vuc', filters.area);
  if (filters.q) {
    const term = `(SELECT NULLIF(public.fn_pitch_search(${bind(params, filters.q)}), ''))`;
    // Match the small pitch directory once, independently of booking volume.
    const pitchMatch = `strpos(lower(sb.ma_san), ${term}) > 0
      OR strpos(sb.ten_san_search, ${term}) > 0
      OR strpos(kv.ten_khu_vuc_search, ${term}) > 0
      OR sb.ma_chu_san IN (SELECT ma_chu_san FROM chu_san WHERE strpos(public.fn_pitch_search(ho_va_ten), ${term}) > 0)`;
    where.push(isPitch ? `(${pitchMatch})` : `(strpos(lower(ds.ma_dat_san), ${term}) > 0
      OR strpos(lower(ds.ma_khach_hang), ${term}) > 0
      OR strpos(lower(tt.ma_thanh_toan), ${term}) > 0
      OR ds.ma_san IN (SELECT sb.ma_san ${pitchFrom} WHERE ${pitchMatch})
      OR ds.ma_khach_hang IN (SELECT ma_khach_hang FROM khach_hang WHERE strpos(public.fn_pitch_search(ho_va_ten), ${term}) > 0))`);
  }
  if (isPitch) {
    equal('sb.loai_san', filters.type);
    equal('sb.trang_thai', filters.status);
  } else {
    equal('ds.ma_san', filters.pitch);
    equal('ds.ma_khach_hang', filters.customer);
    equal('ds.trang_thai_dat', filters.bookingStatus);
    equal('tt.trang_thai_thanh_toan', filters.paymentStatus || filters.status);
    if (filters.dateFrom) where.push(`ds.ngay_dat >= ${bind(params, filters.dateFrom)}::date`);
    if (filters.dateTo) where.push(`ds.ngay_dat <= ${bind(params, filters.dateTo)}::date`);
    if (filters.issued) where.push('tt.ma_thanh_toan IS ' + (filters.issued === 'yes' ? 'NOT NULL' : 'NULL'));
    switch (filters.time) {
      case 'live': where.push(`ds.trang_thai_dat = 'Da xac nhan' AND ${live}`); break;
      case 'upcoming': where.push(`${start} > ${now} AND ds.trang_thai_dat IN ('Cho xac nhan','Da xac nhan')`); break;
      case 'past': where.push(`${end} <= ${now}`); break;
      case 'actionable': where.push(`${state} = 'pending'`); break;
      case 'expired': where.push(`${state} IN ('started', 'ended')`); break;
    }
    switch (filters.finance) {
      case 'review': where.push("tt.financial_state NOT IN ('paid','unpaid','not_required','not_eligible')"); break;
      case 'undated': where.push("tt.financial_state = 'paid' AND tt.thoi_diem_thanh_toan IS NULL"); break;
      case 'missing': where.push("tt.financial_state = 'missing_invoice'"); break;
      default: equal('tt.financial_state', filters.finance);
    }
  }
  return where.length ? 'WHERE ' + where.join(' AND ') : '';
}

function pitchQuery(sort) {
  const byPrice = sort === 'asc' ? 'price ASC, ' : sort === 'desc' ? 'price DESC, ' : '';
  return {
    keys: `SELECT sb.ma_san AS id, sb.gia_thue AS price ${pitchFrom}`,
    order: byPrice + 'id',
    rows: `SELECT ${pitchDetails} ${pitchFrom} JOIN page ON page.id = sb.ma_san`,
  };
}

// Reconcile before pagination only when filtering on the reconciliation result.
// In that case share the filtered keys and state between count and page.
function transactionQuery(filters) {
  const direction = filters.sort === 'asc' ? 'ASC' : 'DESC';
  const checked = 'JOIN v_doi_soat_hoa_don tt ON tt.ma_dat_san = ds.ma_dat_san';
  const raw = 'LEFT JOIN thanh_toan tt ON tt.ma_dat_san = ds.ma_dat_san';
  const needsPayment = filters.paymentStatus || filters.status || filters.issued || filters.q;
  // Only the selected page needs customer, owner and area display fields.
  const needsPitch = filters.owner || filters.area || ['actionable', 'expired'].includes(filters.time);
  return {
    keys: `SELECT ds.ma_dat_san AS id, ds.ngay_dat AS day_key, kg.gio_bat_dau AS slot_key
      ${filters.finance ? ', tt.financial_state' : ''}
      FROM dat_san ds JOIN khung_gio kg ON kg.ma_khung_gio = ds.ma_khung_gio
      ${needsPitch ? 'JOIN san_bong sb ON sb.ma_san = ds.ma_san' : ''}
      ${filters.finance ? checked : needsPayment ? raw : ''}`,
    order: `day_key ${direction}, slot_key ${direction}, id ${direction}`,
    rows: `SELECT ${bookingFields}, ${filters.finance ? 'page' : 'tt'}.financial_state
      ${bookingFrom} JOIN page ON page.id = ds.ma_dat_san ${filters.finance ? raw :
        'JOIN LATERAL (SELECT * FROM v_doi_soat_hoa_don v WHERE v.ma_dat_san = page.id OFFSET 0) tt ON true'}`,
  };
}

async function list(section, filters, { limit, offset }) {
  const isPitch = section === 'pitches';
  const params = [];
  const where = filterSql(isPitch, filters, params);
  const { keys, order, rows } = isPitch ? pitchQuery(filters.sort) : transactionQuery(filters);
  const size = bind(params, limit);
  const skip = bind(params, offset);
  // The exact code inputs remain usable for records beyond the bounded suggestions.
  const result = await db.query(`
    WITH filtered AS (${keys} ${where}),
    tally AS (SELECT count(*)::integer AS total FROM filtered),
    page AS (
      SELECT * FROM filtered ORDER BY ${order} LIMIT ${size}::int
      OFFSET LEAST(${skip}::bigint, (SELECT GREATEST(total - 1, 0) / ${size}::int * ${size}::int FROM tally))
    )
    SELECT (SELECT total FROM tally) AS total,
           ARRAY(SELECT row_to_json(r) FROM (${rows} ORDER BY ${order}) r) AS rows,
           json_build_object(
             'area', ARRAY(SELECT json_build_array(ma_khu_vuc, ten_khu_vuc) FROM khu_vuc ORDER BY ma_khu_vuc LIMIT 60),
             'owner', ARRAY(SELECT json_build_array(ma_chu_san, ho_va_ten) FROM chu_san ORDER BY ma_chu_san LIMIT 60)
           ) AS suggestions
  `, params);
  return result.rows[0];
}

async function detail(section, id) {
  const sql = section === 'pitches'
    ? `SELECT ${pitchDetails} ${pitchFrom} WHERE sb.ma_san = $1`
    : `SELECT ${bookingFields}, tt.financial_state, ${detailFields}
       ${bookingFrom} JOIN v_doi_soat_hoa_don tt ON tt.ma_dat_san = ds.ma_dat_san
       WHERE ds.ma_dat_san = $1`;
  const { rows } = await db.query(sql, [id]);
  return rows[0];
}

module.exports = { list, detail };
