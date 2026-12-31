const db = require('../config/database');

const INVOICE_FIELDS = `
  SELECT
    ds.ma_dat_san,
    ds.ngay_dat,
    ds.trang_thai_dat,
    ds.ma_khach_hang,
    ds.ma_san,
    sb.ten_san,
    sb.dia_chi,
    sb.loai_san,
    sb.image_url,
    TO_CHAR(kg.gio_bat_dau, 'HH24:MI') AS gio_bat_dau,
    TO_CHAR(kg.gio_ket_thuc, 'HH24:MI') AS gio_ket_thuc,
    tt.ma_thanh_toan, tt.xmin::text AS version,
    tt.tong_tien_san,
    tt.tong_tien_dich_vu,
    tt.tong_tien,
    tt.trang_thai_thanh_toan,
    (ds.tien_san BETWEEN 0.01 AND 9999999999.99
      AND tt.tong_tien BETWEEN 0.01 AND 9999999999.99
      AND tt.tong_tien_san = ds.tien_san
      AND tt.tong_tien = tt.tong_tien_san + tt.tong_tien_dich_vu
      AND tt.tong_tien_dich_vu = (
        SELECT CASE WHEN bool_or(thanh_tien IS DISTINCT FROM so_luong * don_gia)
          THEN NULL ELSE COALESCE(sum(thanh_tien), 0) END
        FROM chi_tiet_dich_vu WHERE ma_dat_san = ds.ma_dat_san
      )) IS TRUE AS "totalsValid"
`;
const BOOKING_FROM = `
  FROM dat_san ds
  JOIN san_bong sb ON sb.ma_san = ds.ma_san
  JOIN khung_gio kg ON kg.ma_khung_gio = ds.ma_khung_gio
`;
const INVOICE_SELECT = `
  ${INVOICE_FIELDS} ${BOOKING_FROM}
  JOIN thanh_toan tt ON tt.ma_dat_san = ds.ma_dat_san
`;

const TRANSACTION_SELECT = `
  ${INVOICE_FIELDS},
    ds.tien_san, ds.ma_khung_gio, kg.la_gio_diem,
    sb.gia_thue, sb.trang_thai, sb.ma_chu_san,
    cs.ho_va_ten AS ten_chu_san, cs.sdt AS sdt_chu_san,
    kv.ma_khu_vuc, kv.ten_khu_vuc, kv.quan_huyen
  ${BOOKING_FROM}
  JOIN chu_san cs ON cs.ma_chu_san = sb.ma_chu_san
  JOIN khu_vuc kv ON kv.ma_khu_vuc = sb.ma_khu_vuc
  LEFT JOIN thanh_toan tt ON tt.ma_dat_san = ds.ma_dat_san
  WHERE ds.ma_dat_san = $1 AND ds.ma_khach_hang = $2
`;

async function findInvoice(bookingId, customerId, executor = db) {
  const result = await executor.query(
    `${INVOICE_SELECT}
     WHERE ds.ma_dat_san = $1
       AND ds.ma_khach_hang = $2
     LIMIT 1`,
    [bookingId, customerId],
  );
  return result.rows[0] || null;
}

async function findSelectedServices(bookingId, executor = db) {
  const result = await executor.query(
    `SELECT
       ct.ma_dich_vu,
       dv.ten_dv,
       ct.so_luong,
       ct.don_gia,
       ct.thanh_tien
     FROM chi_tiet_dich_vu ct
     JOIN dich_vu dv ON dv.ma_dich_vu = ct.ma_dich_vu
     WHERE ct.ma_dat_san = $1
     ORDER BY dv.ten_dv, ct.ma_dich_vu, ct.don_gia`,
    [bookingId],
  );
  return result.rows;
}

async function lockEditableInvoice(client, bookingId, customerId) {
  const result = await client.query(
    `WITH booking AS (
       SELECT ma_dat_san, trang_thai_dat
       FROM dat_san
       WHERE ma_dat_san = $1 AND ma_khach_hang = $2
       FOR UPDATE
     )
     SELECT
       ds.ma_dat_san,
       ds.trang_thai_dat,
       tt.tong_tien,
       tt.trang_thai_thanh_toan
     FROM booking ds
     JOIN thanh_toan tt ON tt.ma_dat_san = ds.ma_dat_san
     FOR UPDATE OF tt`,
    [bookingId, customerId],
  );

  if (!result.rowCount) {
    const error = new Error('Không tìm thấy hóa đơn thuộc tài khoản này.');
    error.code = 'INVOICE_NOT_FOUND';
    throw error;
  }

  const invoice = result.rows[0];
  if (invoice.trang_thai_dat === 'Da huy') {
    const error = new Error('Đơn đã hủy nên không thể thay đổi hóa đơn.');
    error.code = 'BOOKING_CANCELLED';
    throw error;
  }
  if (invoice.trang_thai_dat !== 'Da xac nhan') {
    const error = new Error('Chủ sân cần xác nhận đơn trước khi chọn dịch vụ hoặc thanh toán.');
    error.code = 'BOOKING_NOT_CONFIRMED';
    throw error;
  }
  if (invoice.trang_thai_thanh_toan === 'Da thanh toan') {
    const error = new Error('Hóa đơn đã thanh toán nên không thể thay đổi.');
    error.code = 'INVOICE_ALREADY_PAID';
    throw error;
  }

  if (invoice.trang_thai_thanh_toan !== 'Chua thanh toan') {
    const error = new Error('Trạng thái hóa đơn không hợp lệ.');
    error.code = 'INVOICE_INVALID_STATE';
    throw error;
  }

  // Read again after waiting for the locks so the aggregate sees committed lines.
  return readLockedInvoice(client, bookingId, customerId);
}

// Form amounts are preconditions only. PostgreSQL still prices every write.
function requireMatch(matches) {
  if (!matches) {
    const error = new Error('Stale invoice preview');
    error.code = 'STALE_PREVIEW';
    throw error;
  }
}

function verifyResult(invoice, total, unit, quantity) {
  const cents = value => Math.round(Number(value) * 100);
  requireMatch(invoice.totalsValid && cents(invoice.tong_tien) === cents(total) + cents(unit) * quantity);
}

// Call only after locking the booking and invoice. A fresh READ COMMITTED
// statement sees service edits we waited for. Their trigger updates the
// invoice row, changing xmin even when the final total stays the same.
async function readLockedInvoice(client, bookingId, customerId, review) {
  const { rows: [booking] } = await client.query(TRANSACTION_SELECT, [bookingId, customerId]);
  requireMatch(booking?.totalsValid);
  if (review) {
    requireMatch(review.version === booking.version &&
      review.total === Number(booking.tong_tien));
  }
  return booking;
}

module.exports = {
  healthCheck: db.healthCheck,

  async findServiceCatalog() {
    const result = await db.query(
      `SELECT ma_dich_vu, ten_dv, don_gia
       FROM dich_vu
       ORDER BY ma_dich_vu`,
    );
    return result.rows;
  },

  findInvoice,
  findSelectedServices,

  async getTransactionBundle(bookingId, customerId) {
    return db.withTransaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const { rows: [booking] } = await client.query(TRANSACTION_SELECT, [bookingId, customerId]);
      const services = booking ? await findSelectedServices(bookingId, client) : [];
      return { booking, services };
    });
  },

  readLockedInvoice,

  async getInvoiceBundle(bookingId, customerId) {
    // Keep the header and all historical lines on the same committed snapshot.
    return db.withTransaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const invoice = await findInvoice(bookingId, customerId, client);
      const services = invoice ? await findSelectedServices(bookingId, client) : [];
      return { invoice, services };
    });
  },

  async addService({ bookingId, customerId, serviceId, quantity, review }) {
    return db.withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`invoice:${bookingId}`]);
      const invoice = await lockEditableInvoice(client, bookingId, customerId);
      if (review) {
        requireMatch(review.total === Number(invoice.tong_tien));
        const { rows } = await client.query(
          'SELECT don_gia FROM dich_vu WHERE ma_dich_vu = $1 FOR SHARE', [serviceId],
        );
        requireMatch(rows.length && review.price === Number(rows[0].don_gia));
      }

      const functionResult = await client.query(
        'SELECT fn_them_dich_vu_cho_don($1, $2, $3) AS result',
        [bookingId, serviceId, quantity],
      );
      const message = functionResult.rows[0]?.result || '';
      if (message !== 'Them dich vu vao don thanh cong') {
        const error = new Error(message || 'Không thể thêm dịch vụ vào đơn.');
        error.code = 'ADD_SERVICE_FUNCTION_FAILED';
        error.functionMessage = message;
        throw error;
      }

      const bundle = {
        invoice: await findInvoice(bookingId, customerId, client),
        services: await findSelectedServices(bookingId, client),
      };
      if (review) verifyResult(bundle.invoice, review.total, review.price, quantity);
      return bundle;
    });
  },

  async removeService({ bookingId, customerId, serviceId, review }) {
    return db.withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`invoice:${bookingId}`]);
      const invoice = await lockEditableInvoice(client, bookingId, customerId);
      if (review) {
        requireMatch(review.version === invoice.version && review.total === Number(invoice.tong_tien));
        const { rows: [saved] } = await client.query(
          `SELECT sum(so_luong) AS quantity, sum(thanh_tien) AS amount
           FROM chi_tiet_dich_vu WHERE ma_dat_san=$1 AND ma_dich_vu=$2`,
          [bookingId, serviceId],
        );
        requireMatch(saved.quantity !== null && review.quantity === Number(saved.quantity)
          && review.amount === Number(saved.amount));
      }

      const result = await client.query(
        `DELETE FROM chi_tiet_dich_vu
         WHERE ma_dat_san = $1
           AND ma_dich_vu = $2`,
        [bookingId, serviceId],
      );
      if (!result.rowCount) {
        const error = new Error('Dịch vụ không có trong đơn đặt sân.');
        error.code = 'BOOKING_SERVICE_NOT_FOUND';
        throw error;
      }

      const bundle = {
        invoice: await findInvoice(bookingId, customerId, client),
        services: await findSelectedServices(bookingId, client),
      };
      if (review) verifyResult(bundle.invoice, review.total, review.amount, -1);
      return bundle;
    });
  },

  async payInvoice({ bookingId, customerId, review }) {
    return db.withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`invoice:${bookingId}`]);
      const current = await lockEditableInvoice(client, bookingId, customerId);
      if (review) requireMatch(review.version === current.version && review.total === Number(current.tong_tien));

      const functionResult = await client.query(
        'SELECT fn_thanh_toan_hoa_don($1) AS result',
        [bookingId],
      );
      const message = functionResult.rows[0]?.result || '';
      if (message !== 'Thanh toan hoa don thanh cong') {
        const error = new Error(message || 'Không thể thanh toán hóa đơn.');
        error.code = 'PAYMENT_FUNCTION_FAILED';
        error.functionMessage = message;
        throw error;
      }

      const bundle = {
        invoice: await findInvoice(bookingId, customerId, client),
        services: await findSelectedServices(bookingId, client),
      };
      return bundle;
    });
  },
};
