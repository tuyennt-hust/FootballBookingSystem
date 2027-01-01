const { normalizePage, pageBounds, pageMetadata } = require('../utils/pagination');
const { bookingFilters } = require('../utils/ownerBookings');
const ownerRepository = require('../repositories/ownerRepository');
const { getOverview, getSchedule } = require('./ownerOperationsService');
const { invoiceStatus } = require('../utils/transaction');
const { amount } = require('../utils/formatMoney');
const AppError = require('../utils/AppError');
const { formatDateLabel } = require('../utils/dateTime');
const {
  bookingStatusMeta,
  bookingStatusTabs,
  getStatusFilterValue,
  normalizeBookingId,
  toDateInput,
} = require('../utils/booking');
const {
  getPitchImage,
  pitchTypeLabel,
  pitchStatusMeta,
  PITCH_STATUSES,
  PITCH_TYPES,
} = require('../utils/pitch');
const { demoEnabled, createFeaturedImageResolver } = require('../utils/featuredImage');
const config = require('../config/env');
const pitchRepository = require('../repositories/pitchRepository');

const {
  normalizePitchId,
  normalizeText,
  requireOwner,
  validatePitchInput,
} = require('../utils/owner');

const PAGE_SIZE = 10;

async function pitchPhotos(hasUpload) {
  const rows = demoEnabled(config) ? await pitchRepository.findDemoIdentities() : [];
  return createFeaturedImageResolver(rows, hasUpload);
}

function mapPitch(record) {
  return {
    ...record,
    gia_thue: Number(record.gia_thue || 0),
    so_don_sap_toi: Number(record.so_don_sap_toi || 0),
    so_don_cho_xac_nhan: Number(record.so_don_cho_xac_nhan || 0),
    imageUrl: getPitchImage(record.loai_san, record.image_url),
    statusMeta: pitchStatusMeta(record.trang_thai),
  };
}

function mapBooking(record) {
  const bookingDate = toDateInput(record.ngay_dat);
  const state = record.operational_state;
  const canConfirm = record.trang_thai_dat === 'Cho xac nhan' && state === 'pending';
  const derivedLabel = { started: 'Đã qua giờ bắt đầu', ended: 'Ca đã kết thúc', unknown: 'Cần kiểm tra' }[state];
  const bookingStatus = derivedLabel
    ? { key: state, label: derivedLabel, className: 'status-unknown' }
    : bookingStatusMeta(record.trang_thai_dat);

  return {
    ...record,
    ngay_dat: bookingDate,
    ngay_dat_label: formatDateLabel(bookingDate),
    tien_san: amount(record.tien_san),
    tong_tien_san: record.ma_thanh_toan ? amount(record.tong_tien_san) : null,
    tong_tien_dich_vu: record.ma_thanh_toan ? amount(record.tong_tien_dich_vu) : null,
    tong_tien: record.ma_thanh_toan ? amount(record.tong_tien) : null,
    timeLabel: `${record.gio_bat_dau} - ${record.gio_ket_thuc}`,
    imageUrl: getPitchImage(record.loai_san, record.image_url),
    bookingStatus,
    paymentStatus: invoiceStatus(record),
    canConfirm,
    confirmReason: canConfirm
      ? 'Đơn hợp lệ và chưa đến giờ bắt đầu.'
      : derivedLabel || 'Đơn không còn ở trạng thái chờ xác nhận.',
  };
}

function mapRepositoryError(error) {
  if (['OWNER_PITCH_NOT_FOUND', 'OWNER_BOOKING_NOT_FOUND'].includes(error.code)) {
    return new AppError(error.message, 404, error.code);
  }
  if (['PITCH_HAS_FUTURE_BOOKINGS', 'PITCH_STATUS_CHANGED', 'PITCH_EDIT_CHANGED'].includes(error.code)) {
    return new AppError(error.message, 409, error.code, { bookingId: error.bookingId });
  }
  if (['BOOKING_NOT_PENDING', 'BOOKING_ALREADY_STARTED', 'PITCH_UNAVAILABLE'].includes(error.code)) {
    return new AppError(error.message, 409, error.code);
  }
  if (error.code === '23503') {
    return new AppError('Khu vực được chọn không tồn tại.', 422, 'AREA_NOT_FOUND');
  }
  if (error.code === 'CREATE_PITCH_FUNCTION_FAILED') {
    return new AppError(error.functionMessage || error.message, 400, error.code);
  }
  return error;
}

module.exports = {
  getOverview,
  getSchedule,

  async getStatus() {
    return ownerRepository.healthCheck();
  },

  async getDashboard(currentUser) {
    const owner = requireOwner(currentUser);
    const data = await ownerRepository.getDashboard(owner.ownerId);

    const statusCounts = Object.fromEntries(PITCH_STATUSES.map((status) => [status, 0]));
    data.pitchStatus.forEach((row) => {
      statusCounts[row.trang_thai] = Number(row.so_luong || 0);
    });

    return {
      owner,
      stats: {
        totalPitches: Number(data.stats.tong_so_san || 0),
        activePitches: Number(data.stats.san_hoat_dong || 0),
        pendingBookings: Number(data.stats.don_cho_xac_nhan || 0),
        todayBookings: Number(data.stats.don_hom_nay || 0),
        paidRevenue: amount(data.stats.paid_revenue),
        outstanding: amount(data.stats.outstanding),
        financialExceptions: data.stats.exceptions,
      },
      statusCounts,
      recentBookings: data.recentBookings.map(mapBooking),
    };
  },

  async getPitchList(currentUser) {
    const owner = requireOwner(currentUser);
    const records = await ownerRepository.findOwnerPitches(owner.ownerId);
    return { owner, pitches: records.map(mapPitch) };
  },

  async getPitchPage(query, currentUser, hasUpload) {
    const owner = requireOwner(currentUser);
    const filters = {
      q: typeof query.q === 'string' ? normalizeText(query.q, 100) : '',
      status: PITCH_STATUSES.includes(query.status) ? query.status : '',
      type: PITCH_TYPES.includes(query.type) ? query.type : '',
      sort: ['asc', 'desc'].includes(query.sort) ? query.sort : '',
    };
    const load = page => ownerRepository.findPitchPage({
      ownerId: owner.ownerId, ...filters, ...pageBounds(page, PAGE_SIZE),
    });
    const page = Math.min(normalizePage(query.page), 1_000_000);
    const [result, image] = await Promise.all([load(page), pitchPhotos(hasUpload)]);
    const pagination = pageMetadata(page, PAGE_SIZE, result.total);
    pagination.page = Math.min(page, pagination.totalPages);
    const { rows } = result.total && page > pagination.page ? await load(pagination.page) : result;
    return {
      owner, filters, pagination, pitchTypes: PITCH_TYPES, statuses: PITCH_STATUSES, pitchStatusMeta, pitchTypeLabel,
      pitches: rows.map(row => ({ ...row, ...image(row), statusMeta: pitchStatusMeta(row.trang_thai) })),
    };
  },

  async getPitchForm(rawPitchId, currentUser, hasUpload) {
    const owner = requireOwner(currentUser);
    const [areas, pitch] = await Promise.all([
      ownerRepository.findAreas(),
      rawPitchId
        ? ownerRepository.findEditablePitch(normalizePitchId(rawPitchId), owner.ownerId)
        : Promise.resolve(null),
    ]);

    if (rawPitchId && !pitch) {
      throw new AppError('Không tìm thấy sân thuộc tài khoản chủ sân này.', 404, 'OWNER_PITCH_NOT_FOUND');
    }

    const image = pitch && await pitchPhotos(hasUpload);
    return {
      owner,
      areas,
      pitch: pitch ? { ...mapPitch(pitch), ...image(pitch) } : null,
      pitchTypeLabel,
      pitchTypes: PITCH_TYPES,
    };
  },

  async createPitch(payload, currentUser, imageUrl = null) {
    const owner = requireOwner(currentUser);
    const input = validatePitchInput(payload);

    try {
      const record = await ownerRepository.createPitch({
        ownerId: owner.ownerId,
        ...input,
        imageUrl,
      });
      return mapPitch(record);
    } catch (error) {
      throw mapRepositoryError(error);
    }
  },

  async updatePitch(rawPitchId, payload, currentUser, imageUrl = null) {
    const owner = requireOwner(currentUser);
    const pitchId = normalizePitchId(rawPitchId);
    const input = validatePitchInput(payload);

    try {
      const result = await ownerRepository.updatePitch({
        pitchId,
        revision: payload.revision,
        ownerId: owner.ownerId,
        ...input,
        imageUrl,
      });
      return {
        pitch: mapPitch(result.pitch),
        previousImageUrl: result.previousImageUrl,
      };
    } catch (error) {
      throw mapRepositoryError(error);
    }
  },

  async getPitchStatus(rawPitchId, currentUser) {
    const owner = requireOwner(currentUser);
    const rows = await ownerRepository.findPitchStatus(normalizePitchId(rawPitchId), owner.ownerId);
    if (!rows.length) {
      throw new AppError('Không tìm thấy sân thuộc tài khoản chủ sân này.', 404, 'OWNER_PITCH_NOT_FOUND');
    }
    return {
      owner, pitch: rows[0], bookings: rows.filter(row => row.ma_dat_san),
      statuses: PITCH_STATUSES, pitchStatusMeta,
    };
  },

  async changePitchStatus(rawPitchId, form, currentUser) {
    requireOwner(currentUser);
    if (form?.confirm !== 'yes' || typeof form.previous !== 'string' || form.previous === form.status) {
      throw new AppError('Vui lòng chọn trạng thái mới và xác nhận thay đổi.', 422, 'CONFIRM_PITCH_STATUS');
    }
    return this.updatePitchStatus(rawPitchId, form.status, currentUser, form.previous);
  },

  async updatePitchStatus(rawPitchId, rawStatus, currentUser, previous) {
    const owner = requireOwner(currentUser);
    const pitchId = normalizePitchId(rawPitchId);
    const status = normalizeText(rawStatus, 30);

    if (!PITCH_STATUSES.includes(status)) {
      throw new AppError('Trạng thái sân không hợp lệ.', 422, 'INVALID_PITCH_STATUS');
    }

    try {
      return mapPitch(await ownerRepository.updatePitchStatus({
        pitchId,
        ownerId: owner.ownerId,
        status,
        previous,
      }));
    } catch (error) {
      throw mapRepositoryError(error);
    }
  },

  async getBookingList(query, currentUser) {
    const owner = requireOwner(currentUser);
    const { page, filters } = bookingFilters(query);

    const clock = await ownerRepository.readClock();
    const load = number => ownerRepository.findOwnerBookings({
      ownerId: owner.ownerId,
      clock,
      ...filters,
      status: getStatusFilterValue(filters.status),
      valid: filters.status === 'valid',
      waiting: filters.status === 'waiting',
      pitchId: filters.pitch,
      ...pageBounds(number, PAGE_SIZE),
    });
    const [result, pitchRecords] = await Promise.all([
      load(page),
      ownerRepository.findOwnerPitches(owner.ownerId, clock),
    ]);

    const pagination = pageMetadata(page, PAGE_SIZE, result.total);
    pagination.page = Math.min(page, pagination.totalPages);
    const { rows } = result.total && page > pagination.page ? await load(pagination.page) : result;

    return {
      owner,
      bookings: rows.map(mapBooking),
      pitches: pitchRecords.map(mapPitch),
      filters,
      statusTabs: bookingStatusTabs(),
      pagination,
    };
  },

  async getBookingDetail(rawBookingId, currentUser) {
    const owner = requireOwner(currentUser);
    const bookingId = normalizeBookingId(rawBookingId);
    if (!bookingId) {
      throw new AppError('Mã đặt sân không hợp lệ.', 400, 'INVALID_BOOKING_ID');
    }

    const record = await ownerRepository.findOwnerBookingById(bookingId, owner.ownerId);
    if (!record) {
      throw new AppError('Không tìm thấy đơn đặt sân thuộc hệ thống sân của bạn.', 404, 'OWNER_BOOKING_NOT_FOUND');
    }
    return mapBooking(record);
  },

  async confirmBooking(rawBookingId, currentUser) {
    const owner = requireOwner(currentUser);
    const bookingId = normalizeBookingId(rawBookingId);
    if (!bookingId) {
      throw new AppError('Mã đặt sân không hợp lệ.', 400, 'INVALID_BOOKING_ID');
    }

    try {
      return mapBooking(await ownerRepository.confirmBooking({
        bookingId,
        ownerId: owner.ownerId,
      }));
    } catch (error) {
      throw mapRepositoryError(error);
    }
  },

  _private: {
    mapBooking,
    mapPitch,
    requireOwner,
    validatePitchInput,
  },
};
