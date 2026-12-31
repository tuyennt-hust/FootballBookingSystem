const db = require('../config/database');
const { FINANCIAL_TOTALS } = require('./reporting');
const { bind, readPage } = require('./pagination');
const { OPERATIONAL_PITCH } = require('./operationalPitch');

const LOCAL_TIME = "(statement_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')";
const PAGE_TIME = '$2::timestamp';
const START = '(ds.ngay_dat + kg.gio_bat_dau)';
const END = '(ds.ngay_dat + kg.gio_ket_thuc)';
const bookingState = clock => `fn_owner_booking_state(ds.trang_thai_dat, ${OPERATIONAL_PITCH},
  ${START}, ${END}, ${clock})`;

// Bind one database wall time across the page's count, rows and pitch summaries.
// Return text to avoid converting a local timestamp through the Node host timezone.
async function readClock() {
  return (await db.query(`SELECT ${LOCAL_TIME}::text AS local_time`)).rows[0].local_time;
}

const ownerPitchSelect = clock => `
  SELECT
    sb.ma_san,
    sb.ten_san,
    sb.dia_chi,
    sb.loai_san,
    sb.gia_thue,
    sb.trang_thai,
    sb.ma_chu_san,
    sb.ma_khu_vuc,
    sb.image_url,
    kv.ten_khu_vuc,
    kv.quan_huyen,
    COUNT(ds.ma_dat_san) FILTER (
      WHERE ds.trang_thai_dat IS DISTINCT FROM 'Da huy'
        AND ${START} > ${clock}
    )::INTEGER AS so_don_sap_toi,
    COUNT(ds.ma_dat_san) FILTER (
      WHERE ${bookingState(clock)} = 'pending'
    )::INTEGER AS so_don_cho_xac_nhan
  FROM san_bong sb
  JOIN khu_vuc kv ON kv.ma_khu_vuc = sb.ma_khu_vuc
  LEFT JOIN dat_san ds ON ds.ma_san = sb.ma_san
  LEFT JOIN khung_gio kg ON kg.ma_khung_gio = ds.ma_khung_gio
`;

const OWNER_PITCH_GROUP_BY = `
  GROUP BY
    sb.ma_san,
    sb.ten_san,
    sb.dia_chi,
    sb.loai_san,
    sb.gia_thue,
    sb.trang_thai,
    sb.ma_chu_san,
    sb.ma_khu_vuc,
    sb.image_url,
    kv.ten_khu_vuc,
    kv.quan_huyen
`;

const ownerBookingSelect = (clock, contact = false) => `
  SELECT
    ds.ma_dat_san,
    ds.ngay_dat,
    ds.trang_thai_dat,
    ds.tien_san,
    ds.ma_san,
    ds.ma_khach_hang,
    ds.ma_khung_gio,
    sb.ten_san,
    sb.dia_chi,
    sb.loai_san,
    sb.gia_thue,
    sb.image_url,
    sb.ma_chu_san,
    kh.ho_va_ten AS ten_khach_hang,
    ${contact ? 'kh.sdt AS sdt_khach_hang,' : ''}
    ${bookingState(clock)} AS operational_state,
    TO_CHAR(kg.gio_bat_dau, 'HH24:MI') AS gio_bat_dau,
    TO_CHAR(kg.gio_ket_thuc, 'HH24:MI') AS gio_ket_thuc,
    kg.la_gio_diem,
    tt.ma_thanh_toan,
    tt.financial_state,
    tt.tong_tien_san,
    tt.tong_tien_dich_vu,
    tt.tong_tien,
    tt.trang_thai_thanh_toan,
    ${START} AT TIME ZONE 'Asia/Ho_Chi_Minh' AS bat_dau_luc
  FROM dat_san ds
  JOIN san_bong sb ON sb.ma_san = ds.ma_san
  JOIN khach_hang kh ON kh.ma_khach_hang = ds.ma_khach_hang
  JOIN khung_gio kg ON kg.ma_khung_gio = ds.ma_khung_gio
  JOIN v_doi_soat_hoa_don tt ON tt.ma_dat_san = ds.ma_dat_san
`;

async function nextPitchId(executor) {
  const result = await executor.query(`
    SELECT COALESCE(
      MAX(CAST(SUBSTRING(ma_san FROM 2) AS INTEGER)),
      0
    ) + 1 AS next_number
    FROM san_bong
    WHERE ma_san ~ '^S[0-9]+$'
  `);

  const nextNumber = Number(result.rows[0].next_number);
  return `S${String(nextNumber).padStart(2, '0')}`;
}

async function findOwnerPitchById(pitchId, ownerId, executor = db) {
  const result = await executor.query(
    `${ownerPitchSelect(LOCAL_TIME)}
     WHERE sb.ma_san = $1
       AND sb.ma_chu_san = $2
     ${OWNER_PITCH_GROUP_BY}
     LIMIT 1`,
    [pitchId, ownerId],
  );

  return result.rows[0] || null;
}

async function findOwnerBookingById(bookingId, ownerId, executor = db, contact = false) {
  const result = await executor.query(
    `${ownerBookingSelect(LOCAL_TIME, contact)}
     WHERE ds.ma_dat_san = $1
       AND sb.ma_chu_san = $2
     LIMIT 1`,
    [bookingId, ownerId],
  );

  return result.rows[0] || null;
}

module.exports = {
  healthCheck: db.healthCheck,
  readClock,

  async getDashboard(ownerId) {
    const clock = await readClock();
    const [statsResult, recentBookingsResult, pitchStatusResult] = await Promise.all([
      db.query(`
        SELECT
          (SELECT COUNT(*)::INTEGER
           FROM san_bong sb
           WHERE sb.ma_chu_san = $1) AS tong_so_san,
          (SELECT COUNT(*)::INTEGER
           FROM san_bong sb
           WHERE sb.ma_chu_san = $1
             AND sb.trang_thai = 'Hoat dong') AS san_hoat_dong,
          (SELECT COUNT(*)::INTEGER
           FROM dat_san ds
           JOIN san_bong sb ON sb.ma_san = ds.ma_san
           JOIN khung_gio kg ON kg.ma_khung_gio = ds.ma_khung_gio
           WHERE sb.ma_chu_san = $1
             AND ${bookingState(PAGE_TIME)} = 'pending') AS don_cho_xac_nhan,
          (SELECT COUNT(*)::INTEGER
           FROM dat_san ds
           JOIN san_bong sb ON sb.ma_san = ds.ma_san
           WHERE sb.ma_chu_san = $1
             AND ds.ngay_dat = ${PAGE_TIME}::date
             AND ds.trang_thai_dat IS DISTINCT FROM 'Da huy') AS don_hom_nay,
          ${FINANCIAL_TOTALS}
        FROM v_doi_soat_hoa_don f
        JOIN san_bong scope ON scope.ma_san = f.ma_san
        WHERE scope.ma_chu_san = $1
      `, [ownerId, clock]),
      db.query(
        `${ownerBookingSelect(PAGE_TIME)}
         WHERE sb.ma_chu_san = $1
           AND ${bookingState(PAGE_TIME)} IN ('pending', 'confirmed')
           AND ${START} > ${PAGE_TIME}
         ORDER BY ds.ngay_dat, kg.gio_bat_dau, ds.ma_dat_san
         LIMIT 6`,
        [ownerId, clock],
      ),
      db.query(`
        SELECT trang_thai, COUNT(*)::INTEGER AS so_luong
        FROM san_bong
        WHERE ma_chu_san = $1
        GROUP BY trang_thai
      `, [ownerId]),
    ]);

    return {
      stats: statsResult.rows[0],
      recentBookings: recentBookingsResult.rows,
      pitchStatus: pitchStatusResult.rows,
    };
  },

  async findAreas() {
    const result = await db.query(`
      SELECT ma_khu_vuc, ten_khu_vuc, quan_huyen
      FROM khu_vuc
      ORDER BY quan_huyen, ten_khu_vuc
    `);
    return result.rows;
  },

  async findOwnerPitches(ownerId, clock) {
    const result = await db.query(
      `${ownerPitchSelect(clock ? PAGE_TIME : LOCAL_TIME)}
       WHERE sb.ma_chu_san = $1
       ${OWNER_PITCH_GROUP_BY}
       ORDER BY sb.ma_san`,
      clock ? [ownerId, clock] : [ownerId],
    );
    return result.rows;
  },

  findOwnerPitchById,

  async createPitch({ ownerId, name, address, pitchType, price, areaId, imageUrl }) {
    return db.withTransaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('pitch-id-generation'))");

      const pitchId = await nextPitchId(client);
      const functionResult = await client.query(
        'SELECT fn_them_san_bong($1, $2, $3, $4, $5, $6, $7) AS result',
        [pitchId, name, address, pitchType, price, ownerId, areaId],
      );
      const message = functionResult.rows[0]?.result || '';

      if (message !== 'Them san bong thanh cong') {
        const error = new Error(message || 'Không thể thêm sân bóng.');
        error.code = 'CREATE_PITCH_FUNCTION_FAILED';
        error.functionMessage = message;
        throw error;
      }

      if (imageUrl) {
        await client.query(
          'UPDATE san_bong SET image_url = $1 WHERE ma_san = $2',
          [imageUrl, pitchId],
        );
      }

      const pitch = await findOwnerPitchById(pitchId, ownerId, client);
      return pitch;
    });
  },

  async updatePitch({ pitchId, ownerId, name, address, pitchType, price, areaId, imageUrl }) {
    return db.withTransaction(async (client) => {
      const lockResult = await client.query(
        `SELECT ma_san, image_url
         FROM san_bong
         WHERE ma_san = $1 AND ma_chu_san = $2
         FOR UPDATE`,
        [pitchId, ownerId],
      );

      if (!lockResult.rowCount) {
        const error = new Error('Không tìm thấy sân thuộc tài khoản chủ sân này.');
        error.code = 'OWNER_PITCH_NOT_FOUND';
        throw error;
      }

      const previousImageUrl = lockResult.rows[0].image_url || null;
      await client.query(`
        UPDATE san_bong
        SET ten_san = $1,
            dia_chi = $2,
            loai_san = $3,
            gia_thue = $4,
            ma_khu_vuc = $5,
            image_url = COALESCE($6, image_url)
        WHERE ma_san = $7
          AND ma_chu_san = $8
      `, [name, address, pitchType, price, areaId, imageUrl, pitchId, ownerId]);

      const pitch = await findOwnerPitchById(pitchId, ownerId, client);
      return { pitch, previousImageUrl };
    });
  },

  async updatePitchStatus({ pitchId, ownerId, status }) {
    return db.withTransaction(async (client) => {
      const lockResult = await client.query(
        `SELECT ma_san, trang_thai
         FROM san_bong
         WHERE ma_san = $1 AND ma_chu_san = $2
         FOR UPDATE`,
        [pitchId, ownerId],
      );

      if (!lockResult.rowCount) {
        const error = new Error('Không tìm thấy sân thuộc tài khoản chủ sân này.');
        error.code = 'OWNER_PITCH_NOT_FOUND';
        throw error;
      }

      if (lockResult.rows[0].trang_thai === status) {
        return findOwnerPitchById(pitchId, ownerId, client);
      }

      if (status !== 'Hoat dong') {
        // Keep the existing future-only rule for permanent shutdown. Maintenance
        // also blocks ongoing reservations, including unknown occupancy states.
        const cutoff = status === 'Bao tri' ? END : START;
        const { rows: [conflict] } = await client.query(`
          SELECT ds.ma_dat_san, to_char(${START}, 'DD/MM/YYYY HH24:MI') AS start_time,
                 to_char(kg.gio_ket_thuc, 'HH24:MI') AS end_time
          FROM dat_san ds
          JOIN khung_gio kg ON kg.ma_khung_gio = ds.ma_khung_gio
          WHERE ds.ma_san = $1
            AND ds.trang_thai_dat IS DISTINCT FROM 'Da huy'
            AND ${cutoff} > ${LOCAL_TIME}
          ORDER BY ${START}, ds.ma_dat_san LIMIT 1
        `, [pitchId]);

        if (conflict) {
          const error = new Error(`Chưa thể đổi trạng thái sân. Vui lòng kiểm tra đơn ${conflict.ma_dat_san} (${conflict.start_time} – ${conflict.end_time}).`);
          error.code = 'PITCH_HAS_FUTURE_BOOKINGS';
          throw error;
        }
      }

      if (status === 'Ngung hoat dong') {
        const result = await client.query('SELECT fn_xoa_san_bong($1) AS result', [pitchId]);
        if (result.rows[0]?.result !== 'Ngung hoat dong san thanh cong') {
          const error = new Error(result.rows[0]?.result || 'Không thể ngừng hoạt động sân.');
          error.code = 'STOP_PITCH_FUNCTION_FAILED';
          throw error;
        }
      } else {
        await client.query(
          'UPDATE san_bong SET trang_thai = $1 WHERE ma_san = $2 AND ma_chu_san = $3',
          [status, pitchId, ownerId],
        );
      }

      return findOwnerPitchById(pitchId, ownerId, client);
    });
  },

  async findOwnerBookings({ ownerId, status, pitchId, limit, offset, clock }) {
    const params = [ownerId];
    const conditions = ['sb.ma_chu_san = $1'];
    // Only a pending filter needs a shared time in the count predicate.
    if (status === 'Cho xac nhan' && !clock) clock = await readClock();
    const asOf = clock ? `${bind(params, clock)}::timestamp` : LOCAL_TIME;
    const actionable = `${bookingState(asOf)} = 'pending'`;
    if (status === 'Cho xac nhan') conditions.push(actionable);
    else if (status) conditions.push(`ds.trang_thai_dat = ${bind(params, status)}`);
    if (pitchId) conditions.push(`ds.ma_san = ${bind(params, pitchId)}`);

    const whereSql = conditions.join(' AND ');
    return readPage(
      `SELECT COUNT(*)::INTEGER AS total, ${asOf} AS as_of
       FROM dat_san ds
       JOIN san_bong sb ON sb.ma_san = ds.ma_san
       JOIN khung_gio kg ON kg.ma_khung_gio = ds.ma_khung_gio
       WHERE ${whereSql}`,
      `${ownerBookingSelect(asOf)}
       WHERE ${whereSql}
       ORDER BY
         CASE WHEN ${actionable} THEN ${START} END ASC NULLS LAST,
         ds.ngay_dat DESC,
         kg.gio_bat_dau DESC,
         ds.ma_dat_san DESC`,
      params, limit, offset,
    );
  },

  findOwnerBookingById: (bookingId, ownerId) => findOwnerBookingById(bookingId, ownerId, db, true),

  async confirmBooking({ bookingId, ownerId }) {
    return db.withTransaction(async (client) => {
      const lockResult = await client.query(`
        SELECT ds.ma_dat_san, ds.trang_thai_dat
        FROM dat_san ds
        JOIN san_bong sb ON sb.ma_san = ds.ma_san
        WHERE ds.ma_dat_san = $1
          AND sb.ma_chu_san = $2
        FOR UPDATE OF ds FOR SHARE OF sb
      `, [bookingId, ownerId]);

      if (!lockResult.rowCount) {
        const error = new Error('Không tìm thấy đơn đặt sân thuộc hệ thống sân của bạn.');
        error.code = 'OWNER_BOOKING_NOT_FOUND';
        throw error;
      }

      const booking = lockResult.rows[0];
      if (booking.trang_thai_dat !== 'Cho xac nhan') {
        const error = new Error('Chỉ đơn đang chờ xác nhận mới có thể xác nhận.');
        error.code = 'BOOKING_NOT_PENDING';
        throw error;
      }

      const functionResult = await client.query(
        'SELECT fn_xac_nhan_don_dat_san($1) AS result',
        [bookingId],
      );
      const message = functionResult.rows[0]?.result || '';

      if (message === 'Don da den gio bat dau' || message === 'San khong ton tai hoac khong hoat dong') {
        const started = message === 'Don da den gio bat dau';
        const error = new Error(started ? 'Đơn đã đến hoặc qua giờ bắt đầu nên không thể xác nhận.' : 'Sân hiện không thể nhận đơn.');
        error.code = started ? 'BOOKING_ALREADY_STARTED' : 'PITCH_UNAVAILABLE';
        throw error;
      }
      if (message !== 'Xac nhan don dat san thanh cong') {
        const error = new Error(message || 'Không thể xác nhận đơn đặt sân.');
        error.code = 'CONFIRM_BOOKING_FUNCTION_FAILED';
        throw error;
      }

      const confirmed = await findOwnerBookingById(bookingId, ownerId, client);
      return confirmed;
    });
  },
};
