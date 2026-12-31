const BOOKING_STATUS_META = {
  'Cho xac nhan': {
    key: 'pending',
    label: 'Chờ xác nhận',
    className: 'status-pending',
  },
  'Da xac nhan': {
    key: 'confirmed',
    label: 'Đã xác nhận',
    className: 'status-confirmed',
  },
  'Da huy': {
    key: 'cancelled',
    label: 'Đã hủy',
    className: 'status-cancelled',
  },
};

const PAYMENT_STATUS_META = {
  'Chua thanh toan': {
    key: 'unpaid',
    label: 'Chưa thanh toán',
    className: 'payment-unpaid',
  },
  'Da thanh toan': {
    key: 'paid',
    label: 'Đã thanh toán',
    className: 'payment-paid',
  },
};

const STATUS_FILTERS = {
  all: '',
  pending: 'Cho xac nhan',
  confirmed: 'Da xac nhan',
  cancelled: 'Da huy',
};

function normalizeBookingId(value) {
  const bookingId = String(value || '').trim().toUpperCase();
  if (!/^DS[A-Z0-9_-]{1,17}$/.test(bookingId)) return '';
  return bookingId;
}

function normalizeStatusFilter(value) {
  const key = String(value || 'all').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(STATUS_FILTERS, key) ? key : 'all';
}

function getStatusFilterValue(key) {
  return STATUS_FILTERS[normalizeStatusFilter(key)];
}

function bookingStatusMeta(status) {
  return BOOKING_STATUS_META[status] || {
    key: 'unknown',
    label: status || 'Không xác định',
    className: 'status-unknown',
  };
}

function paymentStatusMeta(status) {
  return PAYMENT_STATUS_META[status] || {
    key: 'unknown',
    label: status || 'Không xác định',
    className: 'payment-unknown',
  };
}

function toDateInput(value) {
  if (typeof value === 'string') return value.slice(0, 10);
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return '';

  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getBookingStart(booking) {
  const date = toDateInput(booking?.ngay_dat);
  const time = String(booking?.gio_bat_dau || '').slice(0, 5);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
    return null;
  }

  // Slots are defined in Vietnam time, independently of the Node host.
  const result = new Date(date + 'T' + time + ':00+07:00');
  return Number.isNaN(result.getTime()) ? null : result;
}

function getCancellationState(booking, now = new Date()) {
  if (!booking) {
    return { allowed: false, reason: 'Không tìm thấy đơn đặt sân.' };
  }

  if (!['Cho xac nhan', 'Da xac nhan', 'Da huy'].includes(booking.trang_thai_dat)) {
    return { allowed: false, reason: 'Cần kiểm tra trạng thái đơn trước khi hủy.' };
  }

  if (booking.trang_thai_dat === 'Da huy') {
    return { allowed: false, reason: 'Đơn đặt sân này đã được hủy.' };
  }
  if (booking.trang_thai_thanh_toan === 'Da thanh toan') {
    return { allowed: false, reason: 'Đơn đã thanh toán nên không thể hủy trực tuyến.' };
  }

  if (!booking.ma_thanh_toan || booking.trang_thai_thanh_toan !== 'Chua thanh toan') {
    return { allowed: false, reason: 'Không thể hủy đơn khi chưa xác định được trạng thái thanh toán.' };
  }

  if (booking.totalsValid === false) {
    return { allowed: false, reason: 'Cần kiểm tra tổng tiền hóa đơn trước khi hủy.' };
  }

  const startAt = getBookingStart(booking);
  if (!startAt) {
    return { allowed: false, reason: 'Không xác định được thời gian bắt đầu của đơn.' };
  }

  if (startAt.getTime() <= now.getTime()) {
    return { allowed: false, reason: 'Đã đến hoặc qua thời gian bắt đầu nên không thể hủy.' };
  }

  return {
    allowed: true,
    reason: 'Có thể hủy trước thời gian bắt đầu nếu đơn chưa thanh toán.',
  };
}

function bookingStatusTabs() {
  return [
    { key: 'all', label: 'Tất cả' },
    { key: 'pending', label: 'Chờ xác nhận' },
    { key: 'confirmed', label: 'Đã xác nhận' },
    { key: 'cancelled', label: 'Đã hủy' },
  ];
}

module.exports = {
  peakPercent: 20,
  bookingStatusTabs,
  bookingStatusMeta,
  getBookingStart,
  getCancellationState,
  getStatusFilterValue,
  normalizeBookingId,
  normalizeStatusFilter,
  paymentStatusMeta,
  toDateInput,
};
