const { OPERATIONAL_PITCH } = require('./operationalPitch');
const { peakPercent } = require('../utils/booking');
const db = require('../config/database');
const { bind, pageRows } = require('./pagination');

const BASE_PUBLIC_SELECT = `
  SELECT
    sb.ma_san,
    sb.ten_san,
    sb.dia_chi,
    sb.loai_san,
    sb.gia_thue,
    sb.trang_thai,
    sb.ma_chu_san,
    cs.ho_va_ten AS ten_chu_san,
    cs.sdt AS sdt_chu_san,
    sb.ma_khu_vuc,
    sb.image_url,
    kv.ten_khu_vuc,
    kv.quan_huyen
  FROM san_bong sb
  JOIN chu_san cs ON cs.ma_chu_san = sb.ma_chu_san
  JOIN khu_vuc kv ON kv.ma_khu_vuc = sb.ma_khu_vuc
`;

module.exports = {
  healthCheck: db.healthCheck,

  // One extra row disqualifies an expanded database without reading the whole table.
  async findDemoIdentities() {
    const { rows } = await db.query(`
      SELECT ma_san, ten_san, dia_chi, loai_san, gia_thue, trang_thai, ma_chu_san, ma_khu_vuc
      FROM san_bong ORDER BY ma_san LIMIT 41
    `);
    return rows;
  },

  async findFeatured(limit = 6) {
    const result = await db.query(
      `${BASE_PUBLIC_SELECT}
       WHERE ${OPERATIONAL_PITCH}
       ORDER BY sb.ma_san
       LIMIT $1`,
      [limit],
    );

    return result.rows;
  },

  async findAreas() {
    const result = await db.query(`
      SELECT
        kv.ma_khu_vuc,
        kv.ten_khu_vuc,
        kv.quan_huyen,
        COUNT(sb.ma_san)::INTEGER AS so_san_hoat_dong
      FROM khu_vuc kv
      LEFT JOIN san_bong sb
        ON sb.ma_khu_vuc = kv.ma_khu_vuc
       AND ${OPERATIONAL_PITCH}
      GROUP BY kv.ma_khu_vuc, kv.ten_khu_vuc, kv.quan_huyen
      ORDER BY kv.quan_huyen, kv.ten_khu_vuc
    `);

    return result.rows;
  },

  async findPublicPitches({ keyword, areaId, pitchType, sortSql, limit, offset }) {
    const conditions = [OPERATIONAL_PITCH];
    const filterParams = [];

    if (keyword) {
      const term = `NULLIF(public.fn_pitch_search(${bind(filterParams, keyword)}), '')`;
      const fields = ['sb.ten_san_search', 'sb.dia_chi_search', 'kv.ten_khu_vuc_search', 'kv.quan_huyen_search'];
      const matches = fields.map(field => `strpos(${field}, ${term}) > 0`);
      conditions.push(`(${matches.join(' OR ')})`);
    }

    if (areaId) conditions.push(`sb.ma_khu_vuc = ${bind(filterParams, areaId)}`);
    if (pitchType) conditions.push(`sb.loai_san = ${bind(filterParams, pitchType)}`);

    const whereSql = conditions.join(' AND ');
    // sortSql comes from the fixed SORT_OPTIONS mapping in pitchService.
    const readSlice = start => pageRows(
      `${BASE_PUBLIC_SELECT}
       WHERE ${whereSql}
       ORDER BY ${sortSql}`,
      filterParams, limit, start,
    );
    const [dataResult, countResult] = await Promise.all([
      readSlice(offset),
      db.query(
        `SELECT COUNT(*)::INTEGER AS total
         FROM san_bong sb
         JOIN khu_vuc kv ON kv.ma_khu_vuc = sb.ma_khu_vuc
         WHERE ${whereSql}`,
        filterParams,
      ),
    ]);

    const total = Number(countResult.rows[0].total);
    // A stale bookmark only needs a new slice, not a second count.
    if (total > 0 && offset >= total) {
      const last = await readSlice(Math.floor((total - 1) / limit) * limit);
      return { rows: last.rows, total };
    }
    return { rows: dataResult.rows, total };
  },

  async findPublicById(pitchId) {
    const result = await db.query(
      `${BASE_PUBLIC_SELECT}
       WHERE sb.ma_san = $1
         AND ${OPERATIONAL_PITCH}
       LIMIT 1`,
      [pitchId],
    );

    return result.rows[0] || null;
  },

  async findAvailability(pitchId, bookingDate) {
    const result = await db.query(`
      SELECT
        kg.ma_khung_gio,
        TO_CHAR(kg.gio_bat_dau, 'HH24:MI') AS gio_bat_dau,
        TO_CHAR(kg.gio_ket_thuc, 'HH24:MI') AS gio_ket_thuc,
        kg.la_gio_diem,
        NOT EXISTS (
          SELECT 1
          FROM dat_san ds
          WHERE ds.ma_san = $1
            AND ds.ma_khung_gio = kg.ma_khung_gio
            AND ds.ngay_dat = $2::DATE
            AND ds.trang_thai_dat IS DISTINCT FROM 'Da huy'
        ) AS con_trong,
        ROUND(
          CASE
            WHEN kg.la_gio_diem THEN sb.gia_thue * ${1 + peakPercent / 100}
            ELSE sb.gia_thue
          END,
          2
        ) AS gia_ca
      FROM khung_gio kg
      CROSS JOIN san_bong sb
      WHERE sb.ma_san = $1
        AND ${OPERATIONAL_PITCH}
      ORDER BY kg.gio_bat_dau
    `, [pitchId, bookingDate]);

    return result.rows;
  },

  async findRelated(pitchId, areaId, limit = 3) {
    const result = await db.query(
      `${BASE_PUBLIC_SELECT}
       WHERE ${OPERATIONAL_PITCH}
         AND sb.ma_san <> $1
         AND sb.ma_khu_vuc = $2
       ORDER BY sb.ten_san, sb.ma_san
       LIMIT $3`,
      [pitchId, areaId, limit],
    );

    return result.rows;
  },
};
