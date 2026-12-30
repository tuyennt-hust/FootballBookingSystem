const { normalizePage, pageBounds, pageMetadata } = require('../utils/pagination');
const pitchRepository = require('../repositories/pitchRepository');
const AppError = require('../utils/AppError');
const config = require('../config/env');
const { demoEnabled, createFeaturedImageResolver } = require('../utils/featuredImage');
const {
  addDays,
  formatDateInput,
  formatDateLabel,
  getDateWindow,
  parseDateInput,
  timeToMinutes,
} = require('../utils/dateTime');

const { getPitchImage, pitchTypeLabel, PITCH_TYPES } = require('../utils/pitch');
const SORT_OPTIONS = {
  default: 'sb.ma_san ASC',
  price_asc: 'sb.gia_thue ASC, sb.ten_san ASC, sb.ma_san ASC',
  price_desc: 'sb.gia_thue DESC, sb.ten_san ASC, sb.ma_san ASC',
  name_asc: 'sb.ten_san ASC, sb.ma_san ASC',
};
const PAGE_SIZE = 9;
const BOOKING_WINDOW_DAYS = 30;
const LAST_SLOT_START_MINUTES = 20 * 60;

function normalizeText(value, maxLength = 100) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

function searchText(value, limit) {
  // Never send a split surrogate or an embedded NUL to PostgreSQL.
  return normalizeText(value, limit).replace(/[\uD800-\uDBFF]$/, '').replace(/\0/g, '\uFFFD');
}

function listingFilters(query) {
  // Apply the existing 100 UTF-16 unit limit after canonical composition.
  const keyword = typeof query.q === 'string' ? searchText(query.q.normalize('NFC'), 100) : '';
  const areaId = searchText(query.area, 20);
  const requestedPitchType = normalizeText(query.type, 30);
  const pitchType = PITCH_TYPES.includes(requestedPitchType) ? requestedPitchType : '';
  const requestedSort = normalizeText(query.sort, 20) || 'default';
  const sort = Object.prototype.hasOwnProperty.call(SORT_OPTIONS, requestedSort) ? requestedSort : 'default';
  const page = Math.min(normalizePage(query.page), Math.ceil(Number.MAX_SAFE_INTEGER / PAGE_SIZE));
  return { keyword, areaId, pitchType, sort, page };
}

function listingContext(query) {
  const { keyword, areaId, pitchType, sort, page } = listingFilters(query);
  const params = new URLSearchParams();
  if (keyword) params.set('q', keyword);
  if (areaId) params.set('area', areaId);
  if (pitchType) params.set('type', pitchType);
  if (sort !== 'default') params.set('sort', sort);
  if (page > 1) params.set('page', page);
  return params;
}

function normalizePitchId(value) {
  const pitchId = normalizeText(value, 20).toUpperCase();
  if (!/^[A-Z0-9_-]+$/.test(pitchId)) {
    throw new AppError('Mã sân không hợp lệ.', 400, 'INVALID_PITCH_ID');
  }
  return pitchId;
}

function mapCards(rows, demoRows, hasUpload) {
  const resolveImage = createFeaturedImageResolver(demoRows, hasUpload);
  return rows.map(pitch => ({
    ...pitch,
    gia_thue: Number(pitch.gia_thue),
    ...resolveImage(pitch),
  }));
}

function mapPitch(pitch) {
  return {
    ...pitch,
    gia_thue: Number(pitch.gia_thue),
    imageUrl: getPitchImage(pitch.loai_san, pitch.image_url),
  };
}

function getBookingWindow(now = new Date()) {
  return getDateWindow(now, BOOKING_WINDOW_DAYS, LAST_SLOT_START_MINUTES);
}

function normalizeBookingDate(rawDate, now = new Date()) {
  const window = getBookingWindow(now);
  const bookingDate = normalizeText(rawDate, 10) || window.defaultDate;

  if (!parseDateInput(bookingDate)) {
    throw new AppError('Ngày xem lịch không hợp lệ.', 400, 'INVALID_BOOKING_DATE');
  }

  if (bookingDate < window.minDate || bookingDate > window.maxDate) {
    throw new AppError(
      `Chỉ có thể xem và đặt lịch từ ${window.minDate} đến ${window.maxDate}.`,
      400,
      'BOOKING_DATE_OUT_OF_RANGE',
    );
  }

  return { bookingDate, ...window };
}

function mapAvailability(slot, selectedDate, now = new Date()) {
  let available = Boolean(slot.con_trong);
  let state = available ? 'available' : 'booked';
  let statusLabel = available ? 'Còn trống' : 'Đã có người đặt';

  const today = formatDateInput(now);
  const startMinutes = timeToMinutes(slot.gio_bat_dau);
  const currentMinutes = now.getHours() * 60 + now.getMinutes();

  if (selectedDate === today && Number.isFinite(startMinutes) && startMinutes <= currentMinutes) {
    available = false;
    state = 'past';
    statusLabel = 'Đã qua giờ';
  }

  return {
    ma_khung_gio: slot.ma_khung_gio,
    gio_bat_dau: slot.gio_bat_dau,
    gio_ket_thuc: slot.gio_ket_thuc,
    timeLabel: `${slot.gio_bat_dau} - ${slot.gio_ket_thuc}`,
    la_gio_diem: Boolean(slot.la_gio_diem),
    gia_ca: Number(slot.gia_ca),
    available,
    state,
    statusLabel,
  };
}

async function readSchedule(rawPitchId, query, now) {
  const pitchId = normalizePitchId(rawPitchId);
  const dateRange = normalizeBookingDate(query.date, now);
  const pitchRecord = await pitchRepository.findPublicById(pitchId);

  if (!pitchRecord) {
    throw new AppError('Không tìm thấy sân đang hoạt động.', 404, 'PITCH_NOT_FOUND');
  }

  const slotRecords = await pitchRepository.findAvailability(pitchId, dateRange.bookingDate);

  const availability = slotRecords.map((slot) => mapAvailability(slot, dateRange.bookingDate, now));

  return {
    pitch: mapPitch(pitchRecord),
    availability,
    selectedDate: dateRange.bookingDate,
    selectedDateLabel: formatDateLabel(dateRange.bookingDate),
    minDate: dateRange.minDate,
    maxDate: dateRange.maxDate,
    availableCount: availability.filter((slot) => slot.available).length,
  };
}

async function getPitchDetailData(pitchId, query = {}, now = new Date(), hasUpload) {
  const data = await readSchedule(pitchId, query, now);
  const [related, demoRows] = await Promise.all([
    pitchRepository.findRelated(data.pitch.ma_san, data.pitch.ma_khu_vuc, 3),
    demoEnabled(config) ? pitchRepository.findDemoIdentities() : [],
  ]);
  const [pitch, ...relatedPitches] = mapCards([data.pitch, ...related], demoRows, hasUpload);
  const listingParams = listingContext(query);
  return {
    ...data,
    pitch,
    pitchTypeLabel,
    relatedPitches,
    listingParams,
    listingUrl: listingParams.size ? '/san-bong?' + listingParams : '/san-bong',
    tomorrow: formatDateInput(addDays(now, 1)),
    nextDate: data.selectedDate < data.maxDate
      ? formatDateInput(addDays(parseDateInput(data.selectedDate), 1)) : null,
  };
}

async function getBookingSelection({ pitchId, date, slotId }, now = new Date()) {
  const detail = await readSchedule(pitchId, { date }, now);
  const normalizedSlotId = normalizeText(slotId, 20).toUpperCase();
  const slot = detail.availability.find((item) => item.ma_khung_gio === normalizedSlotId);

  if (!slot) {
    throw new AppError('Khung giờ đã chọn không tồn tại.', 400, 'INVALID_TIME_SLOT');
  }

  if (!slot.available) {
    throw new AppError('Khung giờ này không còn khả dụng. Vui lòng chọn khung giờ khác.', 409, 'TIME_SLOT_UNAVAILABLE');
  }

  return {
    pitch: detail.pitch,
    slot,
    selectedDate: detail.selectedDate,
    selectedDateLabel: detail.selectedDateLabel,
  };
}

module.exports = {
  async getStatus() {
    return pitchRepository.healthCheck();
  },

  async getHomePageData(hasUpload) {
    const [featuredPitches, areas, demoRows] = await Promise.all([
      pitchRepository.findFeatured(6),
      pitchRepository.findAreas(),
      demoEnabled(config) ? pitchRepository.findDemoIdentities() : [],
    ]);

    return {
      pitchTypeLabel,
      featuredPitches: mapCards(featuredPitches, demoRows, hasUpload),
      areas,
      pitchTypes: PITCH_TYPES,
    };
  },

  async getPublicPitchList(query = {}, hasUpload) {
    const { keyword, areaId, pitchType, sort, page } = listingFilters(query);

    const [pitchResult, areas, demoRows] = await Promise.all([
      pitchRepository.findPublicPitches({
        keyword,
        areaId,
        pitchType,
        sortSql: SORT_OPTIONS[sort],
        ...pageBounds(page, PAGE_SIZE),
      }),
      pitchRepository.findAreas(),
      demoEnabled(config) ? pitchRepository.findDemoIdentities() : [],
    ]);

    const totalItems = pitchResult.total;
    const pagination = pageMetadata(page, PAGE_SIZE, totalItems);

    if (page > pagination.totalPages && totalItems > 0) pagination.page = pagination.totalPages;

    return {
      pitchTypeLabel,
      pitches: mapCards(pitchResult.rows, demoRows, hasUpload),
      areas,
      pitchTypes: PITCH_TYPES,
      filters: { keyword, areaId, pitchType, sort },
      pagination,
    };
  },

  getPublicPitchDetail: getPitchDetailData,

  getPublicAvailability(pitchId, query = {}) {
    return readSchedule(pitchId, query, new Date());
  },

  getBookingSelection,

  _private: {
    getBookingWindow,
    mapAvailability,
    normalizeBookingDate,
  },
};
