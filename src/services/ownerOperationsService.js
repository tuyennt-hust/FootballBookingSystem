const AppError = require('../utils/AppError');
const { addDays, formatDateInput, formatDateLabel, parseDateInput } = require('../utils/dateTime');
const { normalizePitchId, requireOwner } = require('../utils/owner');
const ownerRepository = require('../repositories/ownerRepository');
const operations = require('../repositories/ownerOperationsRepository');

const labels = {
  available: 'Trống',
  pending: 'Chờ xác nhận',
  confirmed: 'Đã xác nhận',
  ongoing: 'Đang diễn ra',
  ended: 'Đã kết thúc',
  expired: 'Đã qua giờ',
  maintenance: 'Bảo trì',
  inactive: 'Ngừng hoạt động',
  unavailable: 'Không khả dụng',
  review: 'Cần kiểm tra',
};

function scheduleFilters({ date = '', pitch = '', status = '', view = '' }) {
  if ((date && !parseDateInput(date)) || (status && !Object.hasOwn(labels, status))
    || !['', 'agenda'].includes(view) || ![date, pitch, status].every(v => typeof v === 'string')
    || pitch.length > 20) {
    throw new AppError('Bộ lọc lịch sân không hợp lệ.', 400, 'INVALID_SCHEDULE_FILTER');
  }
  return { date, pitch: pitch ? normalizePitchId(pitch) : '', status, view };
}

function cellState(pitch, stage, booking) {
  if (booking) {
    if (booking.state === 'confirmed') {
      if (stage === 'past') return 'ended';
      if (!pitch.operational) return 'review';
      return stage === 'current' ? 'ongoing' : 'confirmed';
    }
    if (['started', 'ended'].includes(booking.state)) return 'expired';
    return booking.state === 'pending' ? 'pending' : 'review';
  }
  if (pitch.trang_thai === 'Bao tri') return 'maintenance';
  if (pitch.trang_thai === 'Ngung hoat dong') return 'inactive';
  if (!pitch.operational) return 'unavailable';
  return stage === 'future' ? 'available' : 'expired';
}

function timetable({ slots, pitches, bookings }, { pitch, status } = {}) {
  const columns = pitches.filter(p => !pitch || p.ma_san === pitch);
  if (pitch && !columns.length) {
    throw new AppError('Không tìm thấy sân thuộc tài khoản này.', 404, 'OWNER_PITCH_NOT_FOUND');
  }
  const occupancy = new Map(bookings.map(b => [JSON.stringify([b.ma_khung_gio, b.ma_san]), b]));
  const rows = slots.map(slot => {
    const cells = columns.map(p => {
      const booking = occupancy.get(JSON.stringify([slot.ma_khung_gio, p.ma_san]));
      const state = cellState(p, slot.stage, booking);
      return { pitch: p, booking, state, matches: !status || state === status };
    });
    return { ...slot, cells };
  });
  return { columns, slots: rows.filter(row => !status || row.cells.some(c => c.matches)) };
}

function offset(date, days) {
  const result = formatDateInput(addDays(parseDateInput(date), days));
  return parseDateInput(result) ? result : '';
}

async function getSchedule(query, user) {
  const owner = requireOwner(user);
  const filters = scheduleFilters(query);
  const clock = await ownerRepository.readClock();
  const today = clock.slice(0, 10);
  const date = filters.date || today;
  const day = await operations.readDay(owner.ownerId, date, clock, filters.pitch);
  const grid = timetable(day, filters);
  const focus = grid.slots.find(s => s.stage !== 'past');
  return {
    owner, labels, today, date, dateLabel: formatDateLabel(date), time: clock.slice(11, 16),
    previous: offset(date, -1), next: offset(date, 1), filters: { ...filters, date },
    pitches: day.pitches, ...grid, focus,
  };
}

async function getOverview(user) {
  const owner = requireOwner(user);
  const clock = await ownerRepository.readClock();
  const today = clock.slice(0, 10);
  const [day, pending, financial] = await Promise.all([
    operations.readDay(owner.ownerId, today, clock),
    operations.readPending(owner.ownerId, clock),
    operations.readFinancialDay(owner.ownerId, today),
  ]);
  const { slots } = timetable(day);
  const current = slots.find(slot => slot.stage === 'current');
  let upcoming = slots.find(slot => slot.stage === 'future');
  let upcomingDate = today;
  if (!upcoming && slots.length && day.pitches.length) {
    upcomingDate = offset(today, 1);
    const tomorrow = await operations.readDay(owner.ownerId, upcomingDate, clock);
    upcoming = timetable(tomorrow).slots[0];
  }
  return {
    owner, labels, today, todayLabel: formatDateLabel(today), time: clock.slice(11, 16),
    pitchCount: day.pitches.length, financial, current, upcoming, upcomingDate,
    pending, pendingCount: pending[0]?.total || 0,
    liveCount: slots.reduce((total, slot) =>
      total + slot.cells.filter(cell => cell.state === 'ongoing').length, 0),
  };
}

module.exports = { getOverview, getSchedule };
