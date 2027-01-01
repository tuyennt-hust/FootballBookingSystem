const AppError = require('../utils/AppError');
const { requireOwner } = require('../utils/owner');
const { parseDateInput } = require('../utils/dateTime');
const { bookingDistribution } = require('../utils/reportingKpis');
const { timeline, statusBands } = require('../utils/analyticsPresentation');
const { snapshot } = require('../repositories/adminStatistics');

function invalid(message) {
  throw new AppError(message, 400, 'INVALID_REPORT');
}

function filters(query) {
  const keys = ['from', 'to', 'basis', 'detail', 'page', 'pitch'];
  if (Object.entries(query).some(([key, value]) => !keys.includes(key) || typeof value !== 'string')) {
    invalid('Bộ lọc không hợp lệ hoặc bị lặp.');
  }
  const { from = '', to = '', basis = 'play', detail = '', page = '1', pitch = '' } = query;
  if ((from && !parseDateInput(from)) || (to && !parseDateInput(to))) {
    invalid('Ngày không hợp lệ. Vui lòng kiểm tra lại lịch.');
  }
  // ISO date-only strings parse as UTC midnight, independent of local DST.
  if (from && to) {
    const days = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
    if (days < 1) invalid('Ngày bắt đầu phải trước hoặc trùng ngày kết thúc.');
    if (days > 1096) invalid('Khi chọn cả hai mốc, khoảng báo cáo tối đa 1.096 ngày, tính cả hai đầu.');
  }
  if (!['play', 'paid'].includes(basis) ||
      !['', 'all', 'paid', 'unpaid', 'cancelled', 'confirmed', 'pending'].includes(detail) ||
      (basis === 'paid' && detail && detail !== 'paid')) invalid('Chỉ số không phù hợp với kỳ báo cáo.');
  if ((!detail && query.page !== undefined) || !/^[1-9]\d{0,6}$/.test(page)) invalid('Trang chi tiết không hợp lệ.');
  if (pitch && !/^S[A-Z0-9_-]{1,19}$/.test(pitch)) invalid('Mã sân không hợp lệ.');
  return { from, to, pitch, basis, detail, page: Number(page) };
}

async function getReport(user, query) {
  const owner = user?.role !== 'Admin';
  const ownerId = owner ? requireOwner(user).ownerId : null;
  const period = filters(query);
  const row = await snapshot(ownerId, period);
  if (period.pitch && !row.options.some(p => p.ma_san === period.pitch)) {
    throw new AppError('Không tìm thấy sân trong phạm vi báo cáo.', 404, 'REPORT_PITCH');
  }
  const distribution = bookingDistribution(row);
  const { total, cancelled } = distribution;
  const counts = { all: total, paid: row.paid, unpaid: row.unpaid, cancelled: cancelled.count,
    confirmed: row.confirmed, pending: row.pending };
  const pages = Math.ceil(counts[period.detail] / 12) || 1;
  if (period.page > pages) invalid('Trang vượt quá số đơn trong kỳ.');
  return {
    ...row, owner, period, pages, distribution,
    timeline: timeline(row.monthly, period),
    bands: period.basis === 'play' ? statusBands(distribution) : [],
    peakDemand: owner ? Math.max(0, ...row.demand.map(slot => slot.bookings)) : 0,
    segmentCounts: Object.fromEntries(row.customerSegments.map(r => [r.phan_loai, r.customers])),
    cancellation: { total, cancelled: cancelled.count, rate: cancelled.rate },
  };
}

module.exports = { getReport, filters };
