const AppError = require('./AppError');
const { normalizePitchId } = require('./owner');
const { parseDateInput } = require('./dateTime');

const options = {
  status: {
    all: 'Tất cả', pending: 'Chờ xác nhận', confirmed: 'Đã xác nhận',
    cancelled: 'Đã hủy', valid: 'Chờ hoặc đã xác nhận', waiting: 'Tất cả đơn chờ, kể cả quá hạn',
  },
  time: { upcoming: 'Sắp tới', live: 'Đang diễn ra', past: 'Đã qua' },
  finance: {
    paid: 'Đã thanh toán', unpaid: 'Chưa thanh toán', not_eligible: 'Chưa thể thanh toán',
    not_required: 'Không cần thanh toán', review: 'Cần kiểm tra',
  },
};

function bookingFilters(query) {
  const invalid = () => {
    throw new AppError('Bộ lọc đơn đặt sân không hợp lệ. Vui lòng kiểm tra lại.', 400, 'INVALID_OWNER_FILTER');
  };
  function value(key) {
    const raw = query[key] ?? '';
    if (typeof raw !== 'string' || /[\x00-\x1f]/.test(raw)) invalid();
    const text = raw.trim().normalize('NFC');
    if (text && options[key] && !Object.hasOwn(options[key], text)) invalid();
    return text;
  }
  const q = value('q');
  const pitch = value('pitch');
  const page = value('page') || '1';
  if (q.length > 100 || pitch.length > 20 || !/^[1-9]\d{0,8}$/.test(page)) invalid();
  const date = value('date');
  const dateFrom = value('dateFrom');
  const dateTo = value('dateTo');
  if ([date, dateFrom, dateTo].some(d => d && !parseDateInput(d))
    || (date && (dateFrom || dateTo)) || (dateFrom && dateTo && dateFrom > dateTo)) invalid();
  return {
    page: Number(page),
    filters: {
      q, pitch: pitch ? normalizePitchId(pitch) : '', status: value('status') || 'all',
      dateFrom: date || dateFrom, dateTo: date || dateTo,
      time: value('time'), finance: value('finance'),
    },
  };
}

const listPath = '/chu-san/don-dat-san';

function bookingUrl(filters, page = 1) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value && !(key === 'status' && value === 'all')) params.set(key, value);
  }
  if (page > 1) params.set('page', String(page));
  return params.size ? listPath + '?' + params : listPath;
}

// Never redirect to an arbitrary client-provided URL.
function bookingOrigin(back) {
  if (back === '/chu-san') return back;
  if (typeof back !== 'string' || back.length > 2048) return '';
  const [path, query = ''] = back.split('?');
  if (![listPath, '/chu-san/lich-san'].includes(path)) return '';
  const params = new URLSearchParams(query);
  return params.size ? path + '?' + params : path;
}

const localClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Ho_Chi_Minh', timeStyle: 'medium', dateStyle: 'short',
});

function lifecycle(row) {
  const events = [];
  function add(label, timestamp, occurred) {
    if (!timestamp && !occurred) return;
    const [date, time] = timestamp ? localClock.format(timestamp).split(', ') : [];
    events.push({ label, time: timestamp ? time + ' ' + date : null });
  }
  add('Tạo đơn', row.thoi_diem_tao, true);
  add('Đã xác nhận', row.thoi_diem_xac_nhan, row.trang_thai_dat === 'Da xac nhan');
  add('Đã thanh toán', row.thoi_diem_thanh_toan, row.trang_thai_thanh_toan === 'Da thanh toan');
  add('Đã hủy', row.thoi_diem_huy, row.trang_thai_dat === 'Da huy');
  return events;
}

module.exports = { bookingFilters, bookingUrl, bookingOrigin, options, lifecycle };
