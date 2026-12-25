const test = require('node:test');
const assert = require('node:assert/strict');
const authRepository = require('../../src/repositories/authRepository');
const authService = require('../../src/services/authService');

const {
  hashPassword,
  normalizeText,
  normalizeUsername,
  toSessionUser,
  validatePassword,
  validateUsername,
  verifyPassword,
} = authService._private;

test('auth normalizes username and display text', () => {
  assert.equal(normalizeUsername('  Khach.Demo_1 '), 'khach.demo_1');
  assert.equal(normalizeText('  Nguyễn   Văn   Demo  '), 'Nguyễn Văn Demo');
});

test('username validation rejects unsafe or too short values', () => {
  assert.throws(() => validateUsername('abc'), /4 đến 50/);
  assert.throws(() => validateUsername('demo user'), /chữ cái/);
  assert.doesNotThrow(() => validateUsername('khach.demo_1'));
});

test('password validation enforces minimum length and bcrypt byte limit', () => {
  assert.throws(() => validatePassword('12345'), /ít nhất 6/);
  assert.throws(() => validatePassword('á'.repeat(37)), /72 byte/);
  assert.doesNotThrow(() => validatePassword('123456'));
});

test('bcrypt hashing and comparison work without storing plaintext', async () => {
  const hash = await hashPassword('123456');
  assert.match(hash, /^\$2a\$/);
  assert.equal(await verifyPassword('123456', hash), true);
  assert.equal(await verifyPassword('wrong-password', hash), false);
});

test('legacy plaintext comparison remains supported for seeded demo accounts', async () => {
  assert.equal(await verifyPassword('123456', '123456'), true);
  assert.equal(await verifyPassword('654321', '123456'), false);
});

test('session user never exposes password fields', () => {
  const sessionUser = toSessionUser({
    ma_tai_khoan: 'TK_KH01', ten_dang_nhap: 'khach01', vai_tro: 'Khach hang',
    ho_va_ten: 'Khách Demo', sdt: '0980000001', ma_khach_hang: 'KH01', ma_chu_san: null,
    mat_khau: 'secret',
  });
  assert.equal(sessionUser.accountId, 'TK_KH01');
  assert.equal(sessionUser.customerId, 'KH01');
  assert.equal(Object.prototype.hasOwnProperty.call(sessionUser, 'mat_khau'), false);
});

test('registerCustomer maps only username unique violations to USERNAME_EXISTS', async () => {
  const origExists = authRepository.usernameExists;
  const origRegister = authRepository.registerCustomer;
  const payload = {
    username: 'newuser_a2',
    password: 'password123',
    confirmPassword: 'password123',
    fullName: 'Nguyen Van Test',
    phone: '0901234567',
  };

  authRepository.usernameExists = async () => false;
  try {
    authRepository.registerCustomer = async () => {
      throw Object.assign(new Error('duplicate username'), {
        code: '23505',
        constraint: 'tai_khoan_ten_dang_nhap_key',
      });
    };
    await assert.rejects(
      authService.registerCustomer(payload),
      (err) => err.status === 409 && err.code === 'USERNAME_EXISTS',
    );

    authRepository.registerCustomer = async () => {
      throw Object.assign(new Error('duplicate pk'), {
        code: '23505',
        constraint: 'khach_hang_pkey',
      });
    };
    await assert.rejects(
      authService.registerCustomer(payload),
      (err) => err.code === '23505' && err.constraint === 'khach_hang_pkey',
    );

    authRepository.registerCustomer = async () => {
      throw Object.assign(new Error('duplicate account pk'), {
        code: '23505',
        constraint: 'tai_khoan_pkey',
      });
    };
    await assert.rejects(
      authService.registerCustomer(payload),
      (err) => err.code === '23505' && err.constraint === 'tai_khoan_pkey',
    );

    authRepository.registerCustomer = async () => {
      throw Object.assign(new Error('Ten dang nhap da ton tai'), {
        code: 'REGISTER_FUNCTION_FAILED',
      });
    };
    await assert.rejects(
      authService.registerCustomer(payload),
      (err) => err.status === 409 && err.code === 'USERNAME_EXISTS',
    );

    authRepository.registerCustomer = async () => {
      throw Object.assign(new Error('Mat khau qua dai'), {
        code: 'REGISTER_FUNCTION_FAILED',
      });
    };
    await assert.rejects(
      authService.registerCustomer(payload),
      (err) => err.status === 422 && err.code === 'INVALID_PASSWORD',
    );

    authRepository.registerCustomer = async () => {
      throw Object.assign(new Error('unexpected sql error'), {
        code: 'REGISTER_FUNCTION_FAILED',
      });
    };
    await assert.rejects(
      authService.registerCustomer(payload),
      (err) => err.code === 'REGISTER_FUNCTION_FAILED' && err.message === 'unexpected sql error',
    );
  } finally {
    authRepository.usernameExists = origExists;
    authRepository.registerCustomer = origRegister;
  }
});
