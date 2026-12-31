const paymentRepository = require('../repositories/paymentRepository');
const AppError = require('../utils/AppError');
const { formatDateLabel } = require('../utils/dateTime');
const { bookingStatusMeta, paymentStatusMeta, toDateInput, getCancellationState } = require('../utils/booking');
const pitchService = require('./pitchService');
const groupServices = require('../utils/serviceGroups');
const { transactionState } = require('../utils/transaction');
const { getPitchImage } = require('../utils/pitch');
const {
  normalizeQuantity,
  normalizeServiceId,
  paymentActionState,
  requireCustomer,
  serviceIcon,
  validateBookingId,
} = require('../utils/payment');

function amount(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null;
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function mapInvoice(record) {
  if (!record) return null;
  const bookingDate = toDateInput(record.ngay_dat);
  return {
    ...record,
    ngay_dat: bookingDate,
    ngay_dat_label: formatDateLabel(bookingDate),
    tong_tien_san: amount(record.tong_tien_san),
    tong_tien_dich_vu: amount(record.tong_tien_dich_vu),
    tong_tien: amount(record.tong_tien),
    timeLabel: `${record.gio_bat_dau} - ${record.gio_ket_thuc}`,
    imageUrl: getPitchImage(record.loai_san, record.image_url),
    bookingStatus: bookingStatusMeta(record.trang_thai_dat),
    paymentStatus: paymentStatusMeta(record.trang_thai_thanh_toan),
  };
}

function mapService(record) {
  return {
    ...record,
    don_gia: amount(record.don_gia),
    so_luong: Number(record.so_luong || 0),
    thanh_tien: amount(record.thanh_tien),
    icon: serviceIcon(record.ten_dv),
  };
}

function repositoryError(error) {
  if (error.code === 'STALE_PREVIEW') {
    return new AppError('Giá hoặc hóa đơn đã thay đổi. Vui lòng kiểm tra lại trước khi tiếp tục.', 409, error.code);
  }
  if (error.code === '22003') {
    return new AppError('Số lượng hoặc số tiền vượt quá giới hạn cho phép.', 422, 'INVOICE_LIMIT_EXCEEDED');
  }
  if (error.functionMessage === 'Tong tien hoa don khong hop le') {
    return new AppError('Tổng tiền hóa đơn cần được xác minh trước khi thanh toán.', 409, 'INVOICE_INVALID_TOTAL');
  }
  const message = error.functionMessage || error.message || 'Không thể xử lý hóa đơn.';
  const statusByCode = {
    INVOICE_NOT_FOUND: 404,
    BOOKING_SERVICE_NOT_FOUND: 404,
    BOOKING_CANCELLED: 409,
    BOOKING_NOT_CONFIRMED: 409,
    INVOICE_ALREADY_PAID: 409,
    INVOICE_INVALID_STATE: 409,
    ADD_SERVICE_FUNCTION_FAILED: 400,
    PAYMENT_FUNCTION_FAILED: 400,
  };
  if (!Object.hasOwn(statusByCode, error.code)) return error;
  return new AppError(message, statusByCode[error.code], error.code);
}

async function getInvoiceData(rawBookingId, currentUser) {
  const user = requireCustomer(currentUser);
  const bookingId = validateBookingId(rawBookingId);
  const [bundle, catalog] = await Promise.all([
    paymentRepository.getInvoiceBundle(bookingId, user.customerId),
    paymentRepository.findServiceCatalog(),
  ]);

  return presentInvoice(bundle, catalog);
}

async function presentInvoice(bundle, catalog) {
  if (!bundle.invoice) {
    throw new AppError('Không tìm thấy hóa đơn thuộc tài khoản này.', 404, 'INVOICE_NOT_FOUND');
  }

  const invoice = mapInvoice(bundle.invoice);
  const state = transactionState(invoice, invoice);
  return {
    invoice,
    actionState: state.needsReview
      ? { canPay: false, canEditServices: false, reason: state.description }
      : paymentActionState(invoice),
    selectedServices: bundle.services.map(mapService),
    serviceCatalog: (catalog || await paymentRepository.findServiceCatalog()).map(mapService),
  };
}

module.exports = {
  async getStatus() {
    return paymentRepository.healthCheck();
  },

  getInvoiceData,
  presentInvoice,

  async getTransactionData(rawBookingId, currentUser, hasPitchImage, now = new Date()) {
    const user = requireCustomer(currentUser);
    const bookingId = validateBookingId(rawBookingId);
    const { booking: row, services } = await paymentRepository.getTransactionBundle(bookingId, user.customerId);
    if (!row) throw new AppError('Không tìm thấy đơn đặt sân thuộc tài khoản này.', 404, 'BOOKING_NOT_FOUND');

    const { imageUrl, imageSrcset, typeLabel } = await pitchService.getCheckoutPitch(row, hasPitchImage);
    const cancellation = getCancellationState(row, now);
    const booking = {
      ...mapInvoice(row), imageUrl, imageSrcset, typeLabel,
      tien_san: amount(row.tien_san),
      canCancel: cancellation.allowed, cancelReason: cancellation.reason,
    };
    const groups = groupServices(services.map(line => ({
      ...line, don_gia: amount(line.don_gia), thanh_tien: amount(line.thanh_tien),
    })));
    booking.totalsValid = row.totalsValid === true &&
      [booking.tien_san, booking.tong_tien_san, booking.tong_tien_dich_vu, booking.tong_tien].every(Number.isFinite);
    for (const group of groups) {
      if (group.lines.some(line => line.don_gia === null || line.thanh_tien === null)) {
        group.amount = null;
        booking.totalsValid = false;
      }
    }
    return { booking, invoice: row.ma_thanh_toan ? booking : null, groups };
  },

  async addService(rawBookingId, payload, currentUser, review) {
    const user = requireCustomer(currentUser);
    const bookingId = validateBookingId(rawBookingId);
    const serviceId = normalizeServiceId(payload.serviceId);
    if (!serviceId) throw new AppError('Mã dịch vụ không hợp lệ.', 422, 'INVALID_SERVICE_ID');
    const quantity = normalizeQuantity(payload.quantity);

    try {
      return await paymentRepository.addService({
        bookingId,
        customerId: user.customerId,
        serviceId,
        quantity,
        ...(review && { review }),
      });
    } catch (error) {
      throw repositoryError(error);
    }
  },

  async removeService(rawBookingId, rawServiceId, currentUser, review) {
    const user = requireCustomer(currentUser);
    const bookingId = validateBookingId(rawBookingId);
    const serviceId = normalizeServiceId(rawServiceId);
    if (!serviceId) throw new AppError('Mã dịch vụ không hợp lệ.', 422, 'INVALID_SERVICE_ID');

    try {
      return await paymentRepository.removeService({
        ...(review && { review }),
        bookingId,
        customerId: user.customerId,
        serviceId,
      });
    } catch (error) {
      throw repositoryError(error);
    }
  },

  async pay(rawBookingId, currentUser, review) {
    const user = requireCustomer(currentUser);
    const bookingId = validateBookingId(rawBookingId);

    try {
      return await paymentRepository.payInvoice({ bookingId, customerId: user.customerId, ...(review && { review }) });
    } catch (error) {
      throw repositoryError(error);
    }
  },

  _private: { mapInvoice, mapService },
};
