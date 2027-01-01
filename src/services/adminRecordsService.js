const AppError = require('../utils/AppError');
const { requireAdmin, BOOKING_STATUSES, PAYMENT_STATUSES } = require('../utils/admin');
const { parseDateInput } = require('../utils/dateTime');
const { bookingStatusMeta, paymentStatusMeta } = require('../utils/booking');
const { PITCH_STATUSES, PITCH_TYPES, pitchTypeLabel, pitchStatusMeta } = require('../utils/pitch');
const { lifecycle } = require('../utils/ownerBookings');
const { invoiceStatus } = require('../utils/transaction');
const { pageBounds, pageMetadata } = require('../utils/pagination');
const { demoEnabled, createFeaturedImageResolver } = require('../utils/featuredImage');
const config = require('../config/env');
const pitches = require('../repositories/pitchRepository');
const records = require('../repositories/adminRecordsRepository');

const pageSize = 12;
const paths = { bookings: '/admin/don-dat-san', invoices: '/admin/hoa-don', pitches: '/admin/san-bong' };
const finance = {
  paid: 'Đã thu hợp lệ', unpaid: 'Còn phải thu', not_required: 'Không cần thanh toán',
  not_eligible: 'Chưa đủ điều kiện', review: 'Cần kiểm tra', missing: 'Thiếu hóa đơn',
  invalid_total: 'Số tiền không khớp', unknown_payment: 'Chưa rõ thanh toán',
  unknown_booking: 'Chưa rõ trạng thái đơn', ineligible_paid: 'Đã thu sai điều kiện',
  undated: 'Đã thu, chưa rõ thời điểm',
};
const time = {
  actionable: 'Có thể xác nhận', expired: 'Chờ quá hạn', upcoming: 'Sắp tới',
  live: 'Đang diễn ra', past: 'Đã kết thúc',
};
const choices = (items, label) => Object.fromEntries(items.map(key => [key, label(key)]));
const payments = choices(PAYMENT_STATUSES, value => paymentStatusMeta(value).label);
const bookingStates = choices(BOOKING_STATUSES, value => bookingStatusMeta(value).label);
const common = {
  q: ['Tìm kiếm'], owner: ['Mã chủ sân'], area: ['Mã khu vực'],
};
const transaction = {
  ...common, pitch: ['Mã sân'], customer: ['Mã khách'],
  bookingStatus: ['Trạng thái đơn', bookingStates], finance: ['Đối soát', finance],
  dateFrom: ['Ngày đá từ'], dateTo: ['Đến ngày'], time: ['Thời điểm', time],
  sort: ['Sắp xếp', { asc: 'Ngày đá tăng dần', desc: 'Ngày đá giảm dần' }],
};
const fields = {
  pitches: {
    ...common, type: ['Loại sân', choices(PITCH_TYPES, pitchTypeLabel)],
    status: ['Trạng thái', choices(PITCH_STATUSES, value => pitchStatusMeta(value).label)],
    sort: ['Sắp xếp', { asc: 'Giá tăng dần', desc: 'Giá giảm dần' }],
  },
  bookings: { ...transaction, paymentStatus: ['Thanh toán đã ghi', payments] },
  invoices: {
    ...transaction, status: ['Thanh toán đã ghi', payments],
    issued: ['Phát hành', { yes: 'Có hóa đơn', no: 'Thiếu hóa đơn' }],
  },
};

function invalid() {
  throw new AppError('Mã hoặc bộ lọc không hợp lệ. Vui lòng kiểm tra lại.', 400, 'INVALID_INSPECTION');
}

function readFilters(section, query) {
  const filters = {};
  const date = query.date;
  if (date !== undefined && (!parseDateInput(date) || query.dateFrom || query.dateTo)) invalid();
  for (const [key, [, options]] of Object.entries(fields[section])) {
    const raw = (key.startsWith('date') && date) || query[key] || '';
    if (typeof raw !== 'string' || raw.length > 100 || /[\x00-\x1f]/.test(raw)) invalid();
    const value = raw.trim().normalize('NFC');
    if (!value) continue;
    if (options && !Object.hasOwn(options, value)) invalid();
    if (key.startsWith('date') && !parseDateInput(value)) invalid();
    if (['pitch', 'customer', 'owner', 'area'].includes(key)) {
      if (!/^[A-Za-z0-9_-]{1,20}$/.test(value)) invalid();
      filters[key] = value.toUpperCase();
    } else filters[key] = value;
  }
  if (filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo) invalid();
  return filters;
}

function context(section, query) {
  const filters = readFilters(section, query);
  const raw = query.page || '1';
  if (typeof raw !== 'string' || !/^[1-9]\d{0,8}$/.test(raw)) invalid();
  const params = new URLSearchParams(filters);
  if (raw !== '1') params.set('page', raw);
  const suffix = params.size ? '?' + params : '';
  const list = paths[section];
  return {
    section, list, filters, fields: fields[section], page: Number(raw), back: list + suffix,
    detailUrl: id => list + '/' + encodeURIComponent(id) + suffix,
  };
}

function describe(row) {
  const state = row.financial_state;
  const status = bookingStatusMeta(row.trang_thai_dat);
  let phase = status.label;
  if (status.key === 'pending') {
    phase = { pending: 'Chờ xác nhận', started: 'Chờ quá hạn', ended: 'Chờ quá hạn' }[row.state] || 'Chờ · cần kiểm tra';
  } else if (status.key === 'confirmed') {
    phase = row.live ? 'Đang diễn ra' : row.past ? 'Đã kết thúc' : status.label;
  }
  const payment = invoiceStatus(row);
  return {
    ...row, phase, status, payment,
    recorded: row.ma_thanh_toan ? paymentStatusMeta(row.trang_thai_thanh_toan).label : 'Chưa có hóa đơn',
    explanation: state === 'missing_invoice' ? 'Thiếu hóa đơn' : finance[state] || 'Cần kiểm tra',
    undated: state === 'paid' && !row.thoi_diem_thanh_toan,
  };
}

async function present(section, rows, hasUpload) {
  if (section !== 'pitches') return rows.map(describe);
  const identities = demoEnabled(config) ? await pitches.findDemoIdentities() : [];
  const image = createFeaturedImageResolver(identities, hasUpload);
  return rows.map(row => ({
    ...row, ...image(row), typeLabel: pitchTypeLabel(row.loai_san),
    status: pitchStatusMeta(row.trang_thai).label,
  }));
}

async function getList(section, query, user, hasUpload) {
  requireAdmin(user);
  const { filters, page } = context(section, query);
  const result = await records.list(section, filters, pageBounds(page, pageSize));
  const pagination = pageMetadata(page, pageSize, result.total);
  pagination.page = Math.min(page, pagination.totalPages);
  const view = context(section, { ...query, page: String(pagination.page) });
  return {
    ...view, [section]: await present(section, result.rows, hasUpload),
    pagination,
    suggestions: result.suggestions,
  };
}

async function getDetail(section, id, query, user, hasUpload) {
  requireAdmin(user);
  const view = context(section, query);
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,20}$/.test(id)) invalid();
  const row = await records.detail(section, id);
  if (!row) throw new AppError('Không tìm thấy bản ghi này.', 404, 'ADMIN_RECORD_NOT_FOUND');
  const [record] = await present(section, [row], hasUpload);
  return { ...view, record, events: section === 'pitches' ? [] : lifecycle(row) };
}

module.exports = { getList, getDetail };
