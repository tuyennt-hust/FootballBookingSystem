const AppError = require('./AppError');
const { PITCH_STATUSES } = require('./pitch');
const { normalizePage } = require('./pagination');
const { normalizeText: cleanText } = require('./serviceInput');

const ACCOUNT_ROLES = ['Khach hang', 'Chu san', 'Admin'];
const ACCOUNT_STATUSES = ['Hoat dong', 'Bi khoa'];
const BOOKING_STATUSES = ['Cho xac nhan', 'Da xac nhan', 'Da huy'];
const PAYMENT_STATUSES = ['Chua thanh toan', 'Da thanh toan'];

function normalizeText(value, maxLength = 120) {
  return cleanText(value, maxLength);
}

function normalizeChoice(value, choices, fallback = '') {
  const normalized = normalizeText(value, 50);
  return choices.includes(normalized) ? normalized : fallback;
}

function requireAdmin(currentUser) {
  if (!currentUser || currentUser.role !== 'Admin') {
    throw new AppError('Chức năng này chỉ dành cho quản trị viên.', 403, 'ADMIN_REQUIRED');
  }
  return currentUser;
}

function validateAccountStatus(value) {
  const status = normalizeChoice(value, ACCOUNT_STATUSES);
  if (!status) throw new AppError('Trạng thái tài khoản không hợp lệ.', 422, 'INVALID_ACCOUNT_STATUS');
  return status;
}

function validateAreaInput(payload = {}) {
  const name = typeof payload.name === 'string' ? normalizeText(payload.name, 101) : '';
  const district = typeof payload.district === 'string' ? normalizeText(payload.district, 101) : '';
  if (name.length > 100) throw new AppError('Tên khu vực không vượt quá 100 ký tự.', 422, 'INVALID_AREA_NAME');
  if (district.length > 100) throw new AppError('Quận/huyện không vượt quá 100 ký tự.', 422, 'INVALID_DISTRICT');
  if (name.length < 2) throw new AppError('Tên khu vực phải có ít nhất 2 ký tự.', 422, 'INVALID_AREA_NAME');
  if (district.length < 2) throw new AppError('Quận/huyện phải có ít nhất 2 ký tự.', 422, 'INVALID_DISTRICT');
  return { name, district };
}

function normalizeAreaId(value) {
  const areaId = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!/^KV[0-9A-Z_-]{1,18}$/.test(areaId)) {
    throw new AppError('Mã khu vực không hợp lệ.', 400, 'INVALID_AREA_ID');
  }
  return areaId;
}

function roleLabel(role) {
  return ({ Admin: 'Quản trị viên', 'Chu san': 'Chủ sân', 'Khach hang': 'Khách hàng' })[role] || role;
}

function statusMeta(status) {
  if (!ACCOUNT_STATUSES.includes(status)) return { key: 'unknown', label: 'Cần kiểm tra', tone: 'warning' };
  return status === 'Hoat dong'
    ? { key: 'active', label: 'Hoạt động', tone: 'success' }
    : { key: 'locked', label: 'Bị khóa', tone: 'danger' };
}

module.exports = {
  ACCOUNT_ROLES,
  ACCOUNT_STATUSES,
  BOOKING_STATUSES,
  PAYMENT_STATUSES,
  PITCH_STATUSES,
  normalizeAreaId,
  normalizeChoice,
  normalizePage,
  normalizeText,
  requireAdmin,
  roleLabel,
  statusMeta,
  validateAccountStatus,
  validateAreaInput,
};
