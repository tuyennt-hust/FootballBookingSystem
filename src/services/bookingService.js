const { normalizePage, pageBounds, pageMetadata } = require('../utils/pagination');
const { isCustomer } = require('../utils/serviceInput');
const bookingRepository = require('../repositories/bookingRepository');
const pitchService = require('./pitchService');
const AppError = require('../utils/AppError');
const { formatDateLabel } = require('../utils/dateTime');
const { getPitchImage } = require('../utils/pitch');
const {
  bookingStatusMeta,
  bookingStatusTabs,
  getCancellationState,
  getStatusFilterValue,
  normalizeBookingId,
  normalizeStatusFilter,
  paymentStatusMeta,
  toDateInput,
} = require('../utils/booking');

const historyRepository = require('../repositories/customerHistory');
const { historyContext, bookingTime } = require('../utils/customerHistory');
const { transactionState } = require('../utils/transaction');

const PAGE_SIZE = 8;

function requireCustomer(currentUser) {
  if (!isCustomer(currentUser)) {
    throw new AppError('Chỉ tài khoản khách hàng mới có thể sử dụng chức năng đặt sân.', 403, 'CUSTOMER_REQUIRED');
  }

  return currentUser;
}

function mapBooking(record, now = new Date()) {
  const bookingDate = toDateInput(record.ngay_dat);
  const cancellation = getCancellationState(record, now);

  return {
    ...record,
    ngay_dat: bookingDate,
    ngay_dat_label: formatDateLabel(bookingDate),
    tien_san: record.tien_san == null ? null : Number(record.tien_san),
    tong_tien_san: record.ma_thanh_toan && record.tong_tien_san != null ? Number(record.tong_tien_san) : null,
    tong_tien_dich_vu: record.ma_thanh_toan && record.tong_tien_dich_vu != null ? Number(record.tong_tien_dich_vu) : null,
    tong_tien: record.ma_thanh_toan && record.tong_tien != null ? Number(record.tong_tien) : null,
    so_loai_dich_vu: Number(record.so_loai_dich_vu || 0),
    timeLabel: `${record.gio_bat_dau} - ${record.gio_ket_thuc}`,
    imageUrl: getPitchImage(record.loai_san, record.image_url),
    bookingStatus: bookingStatusMeta(record.trang_thai_dat),
    paymentStatus: paymentStatusMeta(record.trang_thai_thanh_toan),
    canCancel: cancellation.allowed,
    cancelReason: cancellation.reason,
  };
}

function mapFunctionError(error) {
  if (error.code === '23505' && error.constraint === 'uq_dat_san_active_slot') {
    return new AppError(
      'Ca này vừa có người đặt. Yêu cầu chưa được tạo.',
      409,
      'TIME_SLOT_UNAVAILABLE',
    );
  }

  const message = error.functionMessage || error.message || '';

  if (message.includes('San da duoc dat') || message.includes('trung lich')) {
    return new AppError(
      'Ca này vừa có người đặt. Yêu cầu chưa được tạo.',
      409,
      'TIME_SLOT_UNAVAILABLE',
    );
  }

  if (message.includes('da thanh toan')) {
    return new AppError('Đơn đã thanh toán nên không thể hủy.', 409, 'BOOKING_ALREADY_PAID');
  }

  if (error.code === 'BOOKING_NOT_FOUND' || message.includes('khong ton tai') || message.includes('Không tìm thấy')) {
    return new AppError(message, 404, 'BOOKING_RESOURCE_NOT_FOUND');
  }

  return new AppError(message || 'Không thể xử lý đơn đặt sân.', 400, 'BOOKING_FUNCTION_FAILED');
}

async function getCustomerBooking(rawBookingId, currentUser) {
  const user = requireCustomer(currentUser);
  const bookingId = normalizeBookingId(rawBookingId);

  if (!bookingId) {
    throw new AppError('Mã đặt sân không hợp lệ.', 400, 'INVALID_BOOKING_ID');
  }

  const record = await bookingRepository.findCustomerBookingById(bookingId, user.customerId);
  if (!record) {
    throw new AppError('Không tìm thấy đơn đặt sân thuộc tài khoản này.', 404, 'BOOKING_NOT_FOUND');
  }

  return mapBooking(record);
}

module.exports = {
  async getStatus() {
    return bookingRepository.healthCheck();
  },

  async prepareBooking(query, currentUser, hasUpload) {
    const user = requireCustomer(currentUser);
    const selection = await pitchService.getBookingSelection({
      pitchId: query.pitchId,
      date: query.date,
      slotId: query.slotId,
    });

    return {
      ...selection,
      ...pitchService.checkoutLinks(query),
      pitch: await pitchService.getCheckoutPitch(selection.pitch, hasUpload),
      customer: {
        customerId: user.customerId,
        fullName: user.fullName,
        username: user.username,
      },
    };
  },

  async createBooking(input, currentUser) {
    const user = requireCustomer(currentUser);

    const selection = await pitchService.getBookingSelection({
      pitchId: input.pitchId,
      date: input.date,
      slotId: input.slotId,
    });

    try {
      const record = await bookingRepository.createBooking({
        customerId: user.customerId,
        pitchId: selection.pitch.ma_san,
        slotId: selection.slot.ma_khung_gio,
        bookingDate: selection.selectedDate,
      });

      return mapBooking(record);
    } catch (error) {
      if (
        error.code === 'BOOKING_FUNCTION_FAILED'
        || (error.code === '23505' && error.constraint === 'uq_dat_san_active_slot')
        || String(error.message || '').includes('San da duoc dat')
        || String(error.message || '').includes('trung lich')
      ) {
        throw mapFunctionError(error);
      }
      throw error;
    }
  },

  async historyPage(query, currentUser, hasUpload) {
    const user = requireCustomer(currentUser);
    const now = new Date();
    const context = historyContext(query);
    const { filters, errors, page, hasFilters } = context;
    const rows = Object.keys(errors).length ? [] : await historyRepository.historyRows({
      customerId: user.customerId, now, filters, page, limit: PAGE_SIZE,
    });
    const pagination = pageMetadata(page, PAGE_SIZE, rows[0]?.total || 0);
    pagination.page = Math.min(page, pagination.totalPages);
    const suffix = context.historyUrl({ page: pagination.page }).slice('/lich-su-dat-san'.length);
    const bookings = rows.map(row => {
      const booking = mapBooking(row, now);
      const state = transactionState(booking, booking);
      const label = booking.ma_thanh_toan ? state.payment : 'Chưa có hóa đơn';
      const paymentStatus = state.needsReview || state.cancelled
        ? { key: state.cancelled ? 'cancelled' : 'unknown', className: 'payment-unknown', label }
        : { ...booking.paymentStatus, label };
      return {
        ...booking, ...bookingTime(booking, now), paymentStatus,
        detailUrl: '/dat-san/' + encodeURIComponent(booking.ma_dat_san) + suffix,
      };
    });
    let featured = null;
    if (pagination.page === 1 && !hasFilters && ['all', 'upcoming'].includes(filters.time)
        && ['active', 'future'].includes(bookings[0]?.timeKey)) {
      featured = bookings.shift();
      const { imageUrl, imageSrcset } = await pitchService.getCheckoutPitch(featured, hasUpload);
      Object.assign(featured, { imageUrl, imageSrcset });
    }
    return { ...context, featured, bookings, pagination };
  },

  async getBookingHistory(query, currentUser) {
    const user = requireCustomer(currentUser);
    const statusKey = normalizeStatusFilter(query.status);
    const status = getStatusFilterValue(statusKey);
    const page = normalizePage(query.page);

    const result = await bookingRepository.findCustomerBookings({
      customerId: user.customerId,
      status,
      ...pageBounds(page, PAGE_SIZE),
    });

    const pagination = pageMetadata(page, PAGE_SIZE, result.total);
    if (page > pagination.totalPages && result.total > 0) {
      return this.getBookingHistory({ ...query, page: pagination.totalPages }, currentUser);
    }

    return {
      bookings: result.rows.map((row) => mapBooking(row)),
      filters: { status: statusKey },
      statusTabs: bookingStatusTabs(),
      pagination,
    };
  },

  getBookingDetail: getCustomerBooking,

  async cancelBooking(rawBookingId, currentUser, review) {
    const user = requireCustomer(currentUser);
    const currentBooking = await getCustomerBooking(rawBookingId, currentUser);

    if (!currentBooking.canCancel) {
      throw new AppError(currentBooking.cancelReason, 409, 'BOOKING_CANNOT_CANCEL');
    }

    try {
      const record = await bookingRepository.cancelBooking({
        ...(review && { review }),
        bookingId: currentBooking.ma_dat_san,
        customerId: user.customerId,
      });
      return mapBooking(record);
    } catch (error) {
      if (error.code === 'STALE_PREVIEW') {
        throw new AppError('Đơn đặt sân đã thay đổi. Vui lòng kiểm tra lại trước khi hủy.', 409, error.code);
      }
      if (['BOOKING_NOT_FOUND', 'CANCEL_FUNCTION_FAILED'].includes(error.code)) {
        throw mapFunctionError(error);
      }
      throw error;
    }
  },

  _private: {
    mapBooking,
    requireCustomer,
  },
};
