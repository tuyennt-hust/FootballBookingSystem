const { normalizeStatusFilter, bookingStatusTabs, getBookingStart } = require('./booking');
const { parseDateInput } = require('./dateTime');

const timeTabs = [
  { key: 'all', label: 'Tất cả' },
  { key: 'upcoming', label: 'Sắp tới' },
  { key: 'past', label: 'Đã qua' },
  { key: 'cancelled', label: 'Đã hủy' },
];

function historyContext(query) {
  const errors = {};
  const filters = {
    time: timeTabs.some(tab => tab.key === query.time) ? query.time : 'all',
    status: normalizeStatusFilter(query.status),
    payment: ['paid', 'unpaid', 'missing'].includes(query.payment) ? query.payment : 'all',
    q: '', from: '', to: '',
  };
  if (query.q) {
    const q = typeof query.q === 'string' ? query.q.normalize('NFC') : '';
    if (typeof query.q !== 'string' || /\p{Cc}/u.test(q) || q.trim().length > 100) {
      errors.q = 'Nhập tối đa 100 ký tự, không dùng ký tự điều khiển.';
    } else filters.q = q.trim().replace(/\s+/gu, ' ');
  }
  for (const key of ['from', 'to']) {
    if (!query[key]) continue;
    if (!parseDateInput(query[key])) errors[key] = 'Nhập ngày hợp lệ.';
    else filters[key] = query[key];
  }
  if (filters.to && filters.from > filters.to) errors.to = 'Ngày kết thúc phải từ ngày bắt đầu trở đi.';
  const page = /^[1-9]\d*$/.test(query.page) && Number.isSafeInteger(Number(query.page)) ? Number(query.page) : 1;
  function historyUrl(changes = {}) {
    const values = { ...filters, page, ...changes };
    const params = new URLSearchParams();
    for (const key of Object.keys(filters)) {
      if (values[key] && (key === 'q' || values[key] !== 'all')) params.set(key, values[key]);
    }
    if (values.page > 1) params.set('page', values.page);
    return '/lich-su-dat-san' + (params.size ? '?' + params : '');
  }
  const hasFilters = Boolean(filters.q || filters.from || filters.to
    || filters.status !== 'all' || filters.payment !== 'all' || Object.keys(errors).length);
  return { filters, errors, page, historyUrl, hasFilters, timeTabs, statusTabs: bookingStatusTabs() };
}
function bookingTime(booking, now) {
  const status = booking.trang_thai_dat;
  if (status === 'Da huy') return { timeKey: 'cancelled' };
  const start = getBookingStart(booking);
  const end = getBookingStart({ ...booking, gio_bat_dau: booking.gio_ket_thuc });
  if (!['Da xac nhan', 'Cho xac nhan'].includes(status) || !start || !end || start >= end) {
    return { timeKey: 'unknown' };
  }
  if (start > now) {
    const vietnamDate = ms => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
    const day = vietnamDate(start.getTime());
    const timeHeading = day === vietnamDate(now.getTime()) ? 'Ca hôm nay'
      : day === vietnamDate(now.getTime() + 86400000) ? 'Ca ngày mai' : 'Ca sắp tới';
    return { timeKey: 'future', timeHeading };
  }
  if (status === 'Cho xac nhan') return { timeKey: 'expired' };
  return now < end ? { timeKey: 'active', timeHeading: 'Đang diễn ra' } : { timeKey: 'past' };
}

module.exports = { historyContext, bookingTime };
