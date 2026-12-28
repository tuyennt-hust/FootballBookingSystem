const adminRepository = require('../repositories/adminRepository');
const AppError = require('../utils/AppError');
const { formatDateLabel } = require('../utils/dateTime');
const { bookingStatusMeta, paymentStatusMeta, toDateInput } = require('../utils/booking');
const { getPitchImage, pitchStatusMeta, PITCH_TYPES } = require('../utils/pitch');
const {
  ACCOUNT_ROLES, ACCOUNT_STATUSES, BOOKING_STATUSES, PAYMENT_STATUSES, PITCH_STATUSES,
  normalizeAreaId, normalizeChoice, normalizePage, normalizeText, requireAdmin, roleLabel, statusMeta,
  validateAccountStatus, validateAreaInput,
} = require('../utils/admin');
const { pageBounds, pageMetadata } = require('../utils/pagination');

const PAGE_SIZE = 12;
const REVENUE_FIELDS = ['doanh_thu_tien_san', 'doanh_thu_dich_vu', 'tong_doanh_thu'];

function pagination(page, total) {
  return pageMetadata(page, PAGE_SIZE, total);
}

function moneyRow(row, fields) {
  const copy = { ...row };
  for (const field of fields) {
    if (field in copy) copy[field] = Number(copy[field] || 0);
  }
  return copy;
}

function mapAccount(row, currentUser) {
  return {
    ...row,
    roleLabel: roleLabel(row.vai_tro),
    statusMeta: statusMeta(row.trang_thai),
    canChangeStatus: row.vai_tro !== 'Admin' && row.ma_tai_khoan !== currentUser.accountId,
  };
}

function paymentStatus(value) {
  const meta = paymentStatusMeta(value);
  return { ...meta, tone: meta.key === 'paid' ? 'success' : 'warning' };
}

function mapBooking(row) {
  const date = toDateInput(row.ngay_dat);
  const status = bookingStatusMeta(row.trang_thai_dat);
  return {
    ...moneyRow(row, ['tien_san', 'tong_tien_san', 'tong_tien_dich_vu', 'tong_tien']),
    ngay_dat: date,
    ngay_dat_label: formatDateLabel(date),
    timeLabel: `${row.gio_bat_dau} - ${row.gio_ket_thuc}`,
    bookingStatus: {
      ...status,
      tone: status.key === 'confirmed' ? 'success' : status.key === 'pending' ? 'warning' : 'danger',
    },
    paymentStatus: paymentStatus(row.trang_thai_thanh_toan),
  };
}

function mapInvoice(row) {
  const date = toDateInput(row.ngay_dat);
  return {
    ...moneyRow(row, ['tong_tien_san', 'tong_tien_dich_vu', 'tong_tien']),
    ngay_dat: date,
    ngay_dat_label: formatDateLabel(date),
    paymentStatus: paymentStatus(row.trang_thai_thanh_toan),
  };
}

function mapPitch(row) {
  const meta = pitchStatusMeta(row.trang_thai);
  const tone = row.trang_thai === 'Hoat dong' ? 'success' : row.trang_thai === 'Bao tri' ? 'warning' : 'muted';
  return {
    ...row,
    gia_thue: Number(row.gia_thue || 0),
    so_luot_dat: Number(row.so_luot_dat || 0),
    imageUrl: getPitchImage(row.loai_san, row.image_url),
    statusMeta: { ...meta, tone },
  };
}

function mapError(error) {
  if (error.code === 'ACCOUNT_NOT_FOUND' || error.code === 'AREA_NOT_FOUND') {
    return new AppError(error.message, 404, error.code);
  }
  if (error.code === 'AREA_IN_USE') return new AppError(error.message, 409, error.code);
  if (error.code === '23505') {
    return new AppError('Dữ liệu bị trùng với bản ghi hiện có.', 409, 'DUPLICATE_DATA');
  }
  return error;
}

function dashboardStats(row) {
  return {
    totalAccounts: Number(row.tong_tai_khoan || 0),
    lockedAccounts: Number(row.tai_khoan_bi_khoa || 0),
    totalPitches: Number(row.tong_san || 0),
    activePitches: Number(row.san_hoat_dong || 0),
    totalBookings: Number(row.tong_don || 0),
    pendingBookings: Number(row.don_cho_xac_nhan || 0),
    unpaidInvoices: Number(row.hoa_don_chua_thanh_toan || 0),
    paidRevenue: Number(row.tong_doanh_thu || 0),
  };
}

function mapRevenue(row) {
  return moneyRow(row, REVENUE_FIELDS);
}

module.exports = {
  async getStatus() {
    return adminRepository.healthCheck();
  },

  async getDashboard(user) {
    requireAdmin(user);
    const data = await adminRepository.getDashboard();
    const roleCounts = Object.fromEntries(ACCOUNT_ROLES.map(role => [role, 0]));
    for (const row of data.accountRoles) roleCounts[row.vai_tro] = Number(row.so_luong || 0);
    return {
      stats: dashboardStats(data.stats),
      roleCounts,
      recentBookings: data.recentBookings.map(mapBooking),
      recentPayments: data.recentPayments.map(mapInvoice),
    };
  },

  async getAccounts(query, user) {
    requireAdmin(user);
    const page = normalizePage(query.page);
    const filters = {
      q: normalizeText(query.q, 80),
      role: normalizeChoice(query.role, ACCOUNT_ROLES),
      status: normalizeChoice(query.status, ACCOUNT_STATUSES),
    };
    const result = await adminRepository.findAccounts({ ...filters, ...pageBounds(page, PAGE_SIZE) });
    const metadata = pagination(page, result.total);
    if (page > metadata.totalPages && result.total) {
      return this.getAccounts({ ...query, page: metadata.totalPages }, user);
    }
    return {
      accounts: result.rows.map(row => mapAccount(row, user)),
      filters,
      roles: ACCOUNT_ROLES.map(value => ({ value, label: roleLabel(value) })),
      statuses: ACCOUNT_STATUSES,
      pagination: metadata,
    };
  },

  async setAccountStatus(accountId, rawStatus, user) {
    requireAdmin(user);
    const id = normalizeText(accountId, 20);
    if (id === user.accountId) {
      throw new AppError('Bạn không thể khóa chính tài khoản quản trị đang đăng nhập.', 409, 'CANNOT_LOCK_SELF');
    }
    const status = validateAccountStatus(rawStatus);
    try {
      const existing = await adminRepository.findAccountById(id);
      if (existing?.vai_tro === 'Admin') {
        throw new AppError('Không thay đổi trạng thái tài khoản quản trị viên từ màn hình này.', 403, 'ADMIN_STATUS_PROTECTED');
      }
      return mapAccount(await adminRepository.updateAccountStatus({ accountId: id, status }), user);
    } catch (error) {
      throw mapError(error);
    }
  },

  async getAreas(user) {
    requireAdmin(user);
    const rows = await adminRepository.findAreas();
    return {
      areas: rows.map(row => ({
        ...row,
        so_san: Number(row.so_san || 0),
        so_luot_dat: Number(row.so_luot_dat || 0),
      })),
    };
  },

  async createArea(payload, user) {
    requireAdmin(user);
    try {
      return await adminRepository.createArea(validateAreaInput(payload));
    } catch (error) {
      throw mapError(error);
    }
  },

  async updateArea(areaId, payload, user) {
    requireAdmin(user);
    let area;
    try {
      area = await adminRepository.updateArea({
        areaId: normalizeAreaId(areaId),
        ...validateAreaInput(payload),
      });
    } catch (error) {
      throw mapError(error);
    }
    if (!area) throw new AppError('Không tìm thấy khu vực.', 404, 'AREA_NOT_FOUND');
    return area;
  },

  async deleteArea(areaId, user) {
    requireAdmin(user);
    try {
      return await adminRepository.deleteArea(normalizeAreaId(areaId));
    } catch (error) {
      throw mapError(error);
    }
  },

  async getPitches(query, user) {
    requireAdmin(user);
    const page = normalizePage(query.page);
    const filters = {
      q: normalizeText(query.q, 80),
      status: normalizeChoice(query.status, PITCH_STATUSES),
      type: normalizeChoice(query.type, PITCH_TYPES),
    };
    const result = await adminRepository.findPitches({ ...filters, ...pageBounds(page, PAGE_SIZE) });
    return {
      pitches: result.rows.map(mapPitch),
      filters,
      statuses: PITCH_STATUSES,
      pitchTypes: PITCH_TYPES,
      pagination: pagination(page, result.total),
    };
  },

  async getBookings(query, user) {
    requireAdmin(user);
    const page = normalizePage(query.page);
    const filters = {
      q: normalizeText(query.q, 80),
      bookingStatus: normalizeChoice(query.bookingStatus, BOOKING_STATUSES),
      paymentStatus: normalizeChoice(query.paymentStatus, PAYMENT_STATUSES),
    };
    const result = await adminRepository.findBookings({ ...filters, ...pageBounds(page, PAGE_SIZE) });
    return {
      bookings: result.rows.map(mapBooking),
      filters,
      bookingStatuses: BOOKING_STATUSES,
      paymentStatuses: PAYMENT_STATUSES,
      pagination: pagination(page, result.total),
    };
  },

  async getInvoices(query, user) {
    requireAdmin(user);
    const page = normalizePage(query.page);
    const filters = { status: normalizeChoice(query.status, PAYMENT_STATUSES) };
    const result = await adminRepository.findInvoices({ ...filters, ...pageBounds(page, PAGE_SIZE) });
    return {
      invoices: result.rows.map(mapInvoice),
      filters,
      paymentStatuses: PAYMENT_STATUSES,
      pagination: pagination(page, result.total),
    };
  },

  async getStatistics(user) {
    requireAdmin(user);
    const data = await adminRepository.getStatistics();
    const segmentCounts = { VIP: 0, 'Than thiet': 0, 'Tiem nang': 0 };
    for (const row of data.customerSegments) {
      segmentCounts[row.phan_loai] = (segmentCounts[row.phan_loai] || 0) + 1;
    }
    return {
      topCustomers: data.topCustomers.map(row => ({ ...row, tong_chi_tieu: Number(row.tong_chi_tieu || 0) })),
      segmentCounts,
      monthly: data.monthly.map(row => ({ ...mapRevenue(row), thang: toDateInput(row.thang) })),
      areas: data.areas.map(mapRevenue),
      pitches: data.pitches.map(mapRevenue),
      services: data.services.map(row => moneyRow(row, ['doanh_thu_dich_vu'])),
      cancellation: {
        total: Number(data.cancellation.tong_so_don || 0),
        cancelled: Number(data.cancellation.so_don_huy || 0),
        rate: Number(data.cancellation.ty_le_huy_phan_tram || 0),
      },
    };
  },

  _private: { mapAccount, mapBooking, mapInvoice, mapPitch, pagination, validateAreaInput, normalizeChoice, requireAdmin },
};
