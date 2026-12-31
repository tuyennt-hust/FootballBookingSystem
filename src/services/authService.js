const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const authRepository = require('../repositories/authRepository');
const AppError = require('../utils/AppError');
const { session } = require('../config/env');

const BCRYPT_ROUNDS = 12;
const BCRYPT_HASH_PATTERN = /^\$2[aby]\$/;
const USERNAME_PATTERN = /^[a-zA-Z0-9._]+$/;
const PHONE_PATTERN = /^0\d{9,10}$/;

const ROLE_LABELS = {
  Admin: 'Quản trị viên',
  'Chu san': 'Chủ sân',
  'Khach hang': 'Khách hàng',
};

function normalizeUsername(value) {
  return String(value || '').trim().toLowerCase();
}

// Kept outside the public user DTO. A late session write cannot restore access
// after a password change, even if it recreates a deleted web_session row.
function credentialVersion(account) {
  return crypto.createHmac('sha256', session.secret)
    .update(JSON.stringify(['credential', account.ma_tai_khoan, account.mat_khau]))
    .digest('base64url');
}

function normalizeText(value) {
  return String(value || '').trim().replace(/\s+/g, ' ');
}

function toSessionUser(account) {
  return {
    accountId: account.ma_tai_khoan,
    username: account.ten_dang_nhap,
    role: account.vai_tro,
    status: account.trang_thai,
    roleLabel: ROLE_LABELS[account.vai_tro] || account.vai_tro,
    fullName: account.ho_va_ten,
    phone: account.sdt || null,
    customerId: account.ma_khach_hang || null,
    ownerId: account.ma_chu_san || null,
  };
}

function validateUsername(username) {
  if (username.length < 4 || username.length > 50) {
    throw new AppError('Tên đăng nhập phải có từ 4 đến 50 ký tự.', 422, 'INVALID_USERNAME');
  }

  if (!USERNAME_PATTERN.test(username)) {
    throw new AppError(
      'Tên đăng nhập chỉ được chứa chữ cái, chữ số, dấu chấm và dấu gạch dưới.',
      422,
      'INVALID_USERNAME',
    );
  }
}

function validatePassword(password) {
  const byteLength = Buffer.byteLength(password, 'utf8');

  if (password.length < 6) {
    throw new AppError('Mật khẩu phải có ít nhất 6 ký tự.', 422, 'INVALID_PASSWORD');
  }

  if (byteLength > 72) {
    throw new AppError('Mật khẩu quá dài. Vui lòng dùng tối đa 72 byte.', 422, 'INVALID_PASSWORD');
  }
}

async function hashPassword(password) {
  const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  return hash.replace(/^\$2b\$/, '$2a$');
}

function constantTimePlainEquals(received, expected) {
  if (typeof received !== 'string' || typeof expected !== 'string') return false;
  const a = crypto.createHash('sha256').update(received, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

function isBcryptHash(value) {
  return typeof value === 'string' && BCRYPT_HASH_PATTERN.test(value);
}

async function verifyPassword(password, storedPassword) {
  if (typeof storedPassword !== 'string' || !storedPassword) return false;
  if (isBcryptHash(storedPassword)) {
    if (Buffer.byteLength(password, 'utf8') > 72) return false;
    return bcrypt.compare(password, storedPassword);
  }

  return constantTimePlainEquals(password, storedPassword);
}

async function authenticate({ username: rawUsername, password: rawPassword }) {
  const username = normalizeUsername(rawUsername);
  const password = String(rawPassword || '');

  if (!username || !password) {
    throw new AppError('Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.', 422, 'MISSING_CREDENTIALS');
  }

  const account = await authRepository.findAccountByUsername(username);

  if (!account) {
    throw new AppError('Tên đăng nhập hoặc mật khẩu không đúng.', 401, 'INVALID_CREDENTIALS');
  }

  const isValid = await verifyPassword(password, account.mat_khau);
  if (!isValid) {
    throw new AppError('Tên đăng nhập hoặc mật khẩu không đúng.', 401, 'INVALID_CREDENTIALS');
  }

  if (account.trang_thai !== 'Hoat dong') {
    throw new AppError('Tài khoản đã bị khóa. Vui lòng liên hệ quản trị viên.', 403, 'ACCOUNT_LOCKED');
  }
  let verifiedCredential = account.mat_khau;
  const isLegacyPlainText = !isBcryptHash(account.mat_khau);
  if (isLegacyPlainText && Buffer.byteLength(password, 'utf8') <= 72) {
    const upgradedHash = await hashPassword(password);
    await authRepository.upgradePassword(account.ma_tai_khoan, upgradedHash, account.mat_khau);
    verifiedCredential = upgradedHash;
  }

  const latest = await authRepository.findAccountById(account.ma_tai_khoan);
  if (!latest || (latest.mat_khau !== verifiedCredential && !await verifyPassword(password, latest.mat_khau))) {
    throw new AppError('Tên đăng nhập hoặc mật khẩu không đúng.', 401, 'INVALID_CREDENTIALS');
  }
  if (latest.trang_thai !== 'Hoat dong') {
    throw new AppError('Tài khoản đã bị khóa. Vui lòng liên hệ quản trị viên.', 403, 'ACCOUNT_LOCKED');
  }

  return { ...toSessionUser(latest), credentialVersion: credentialVersion(latest) };
}

function validateContact(fullName, phone) {
  if (fullName.length < 2 || fullName.length > 100 || /\p{Cc}/u.test(fullName)) {
    throw new AppError('Họ và tên phải có từ 2 đến 100 ký tự.', 422, 'INVALID_FULL_NAME');
  }
  if (!PHONE_PATTERN.test(phone)) {
    throw new AppError('Số điện thoại phải bắt đầu bằng 0 và có 10 hoặc 11 chữ số.', 422, 'INVALID_PHONE');
  }
}

function profileVersion(user) {
  return crypto.createHmac('sha256', session.secret)
    .update(JSON.stringify(['profile', user.accountId, user.customerId, user.fullName, user.phone]))
    .digest('base64url');
}

function requireCustomer(user) {
  if (user?.role !== 'Khach hang' || !user.customerId || user.status !== 'Hoat dong') {
    throw new AppError('Không thể cập nhật tài khoản này.', 403, 'FORBIDDEN');
  }
}

async function updateProfile(user, version, payload) {
  requireCustomer(user);
  const fullName = typeof payload.fullName === 'string' ? normalizeText(payload.fullName.normalize('NFC')) : '';
  const phone = typeof payload.phone === 'string' ? payload.phone.trim() : '';
  validateContact(fullName, phone);
  const changed = fullName !== user.fullName || phone !== user.phone;
  if (payload.profileVersion !== profileVersion(user)
    || (changed && !await authRepository.saveProfile(user, fullName, phone, account =>
      credentialVersion(account) === version))) {
    throw new AppError('Thông tin đã thay đổi. Hãy tải lại hồ sơ trước khi chỉnh sửa.', 409, 'STALE_PROFILE');
  }
  return { changed, user: { ...user, fullName, phone } };
}

// Per account across sessions within this server. Reserve before any await
// so concurrent submissions cannot all pass the same limit.
const attempts = new Map();
function reserveAttempt(accountId) {
  if (!attempts.has(accountId)) {
    attempts.set(accountId, 0);
    setTimeout(() => attempts.delete(accountId), 15 * 60_000).unref();
  }
  const count = attempts.get(accountId);
  if (count >= 5) {
    throw new AppError('Bạn đã thử quá nhiều lần. Vui lòng thử lại sau 15 phút.', 429, 'RATE_LIMIT');
  }
  attempts.set(accountId, count + 1);
}

async function changePassword(user, version, { currentPassword, newPassword, confirmPassword }) {
  requireCustomer(user);
  if (!currentPassword || typeof currentPassword !== 'string') {
    throw new AppError('Vui lòng nhập mật khẩu hiện tại.', 422, 'WRONG_PASSWORD');
  }
  validatePassword(typeof newPassword === 'string' ? newPassword : '');
  if (newPassword !== confirmPassword) {
    throw new AppError('Mật khẩu xác nhận không khớp.', 422, 'PASSWORD_MISMATCH');
  }
  if (currentPassword === newPassword) {
    throw new AppError('Mật khẩu mới phải khác mật khẩu hiện tại.', 422, 'PASSWORD_REUSED');
  }
  reserveAttempt(user.accountId);
  const account = await authRepository.findAccountById(user.accountId);
  const stale = new AppError('Tài khoản đã thay đổi. Vui lòng đăng nhập lại.', 409, 'STALE_ACCOUNT');
  if (account?.trang_thai !== 'Hoat dong' || account.vai_tro !== 'Khach hang'
    || account.ma_khach_hang !== user.customerId || credentialVersion(account) !== version) throw stale;
  if (!await verifyPassword(currentPassword, account.mat_khau)) {
    throw new AppError('Mật khẩu hiện tại không đúng.', 422, 'WRONG_PASSWORD');
  }
  const nextHash = await hashPassword(newPassword);
  if (!await authRepository.changePasswordAndRevoke(user, account.mat_khau, nextHash)) throw stale;
}

async function registerCustomer(payload) {
  const username = normalizeUsername(payload.username);
  const password = String(payload.password || '');
  const confirmPassword = String(payload.confirmPassword || '');
  const fullName = normalizeText(payload.fullName);
  const phone = normalizeText(payload.phone);

  validateUsername(username);
  validatePassword(password);

  if (password !== confirmPassword) {
    throw new AppError('Mật khẩu xác nhận không khớp.', 422, 'PASSWORD_MISMATCH');
  }

  validateContact(fullName, phone);

  if (await authRepository.usernameExists(username)) {
    throw new AppError('Tên đăng nhập đã được sử dụng.', 409, 'USERNAME_EXISTS');
  }

  const passwordHash = await hashPassword(password);

  try {
    const account = await authRepository.registerCustomer({
      username,
      passwordHash,
      fullName,
      phone,
    });

    return toSessionUser(account);
  } catch (error) {
    if (error.code === '23505' && error.constraint === 'tai_khoan_ten_dang_nhap_key') {
      throw new AppError('Tên đăng nhập đã được sử dụng.', 409, 'USERNAME_EXISTS');
    }
    if (error.code === 'REGISTER_FUNCTION_FAILED') {
      if (error.message === 'Mat khau qua dai') {
        throw new AppError('Mật khẩu quá dài. Vui lòng dùng tối đa 72 byte.', 422, 'INVALID_PASSWORD');
      }
      if (error.message === 'Ten dang nhap da ton tai') {
        throw new AppError('Tên đăng nhập đã được sử dụng.', 409, 'USERNAME_EXISTS');
      }
    }

    throw error;
  }
}

async function getCurrentUser(accountId) {
  const account = await authRepository.findAccountById(accountId);
  return account ? toSessionUser(account) : null;
}

async function getSessionState(accountId) {
  const account = await authRepository.findAccountById(accountId);
  if (!account) return null;

  return {
    user: toSessionUser(account),
    credentialVersion: credentialVersion(account),
    status: account.trang_thai,
    isLocked: account.trang_thai !== 'Hoat dong',
  };
}

async function withActiveAccountLock(identity, callback) {
  return authRepository.withActiveAccountLock(identity.accountId, account =>
    callback(account && credentialVersion(account) === identity.credentialVersion ? account : null));
}

async function getStatus() {
  return authRepository.healthCheck();
}

module.exports = {
  changePassword,
  profileVersion,
  updateProfile,
  requireCustomer,
  authenticate,
  getCurrentUser,
  getSessionState,
  getStatus,
  registerCustomer,
  withActiveAccountLock,
  _private: {
    constantTimePlainEquals,
    hashPassword,
    isBcryptHash,
    normalizeText,
    normalizeUsername,
    toSessionUser,
    validatePassword,
    validateUsername,
    verifyPassword,
  },
};
