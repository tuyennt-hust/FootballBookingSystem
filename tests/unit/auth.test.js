const test = require('node:test');
const assert = require('node:assert/strict');
const authRepository = require('../../src/repositories/authRepository');
const authService = require('../../src/services/authService');
const authMiddleware = require('../../src/middlewares/authMiddleware');

const {
  constantTimePlainEquals,
  hashPassword,
  isBcryptHash,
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

test('legacy plaintext comparison remains supported and constant-time for seeded demo accounts', async () => {
  assert.equal(await verifyPassword('123456', '123456'), true);
  assert.equal(await verifyPassword('654321', '123456'), false);
  assert.equal(await verifyPassword('123456', ''), false);
  assert.equal(constantTimePlainEquals('abc', 'abc'), true);
  assert.equal(constantTimePlainEquals('abc', 'abcdef'), false);
  assert.equal(constantTimePlainEquals('mật khẩu', 'mật khẩu'), true);
  assert.equal(constantTimePlainEquals(null, 'abc'), false);
  assert.equal(isBcryptHash('$2a$12$' + 'a'.repeat(53)), true);
  assert.equal(isBcryptHash('$2b$12$' + 'a'.repeat(53)), true);
  assert.equal(isBcryptHash('$2y$12$' + 'a'.repeat(53)), true);
  assert.equal(isBcryptHash('$2secret'), false);
});

test('getSessionState reports active, locked, and missing accounts', async () => {
  const origFind = authRepository.findAccountById;
  try {
    authRepository.findAccountById = async () => null;
    assert.equal(await authService.getSessionState('MISSING'), null);

    authRepository.findAccountById = async () => ({
      ma_tai_khoan: 'TK_KH01',
      ten_dang_nhap: 'khach01',
      mat_khau: 'secret',
      vai_tro: 'Khach hang',
      trang_thai: 'Bi khoa',
      ho_va_ten: 'Khach 01',
      sdt: '0900000001',
      ma_khach_hang: 'KH01',
      ma_chu_san: null,
    });
    const locked = await authService.getSessionState('TK_KH01');
    assert.equal(locked.isLocked, true);
    assert.equal(locked.status, 'Bi khoa');
    assert.equal('mat_khau' in locked.user, false);

    authRepository.findAccountById = async () => ({
      ma_tai_khoan: 'TK_KH02',
      ten_dang_nhap: 'khach02',
      mat_khau: 'secret',
      vai_tro: 'Khach hang',
      trang_thai: 'Hoat dong',
      ho_va_ten: 'Khach 02',
      sdt: '0900000002',
      ma_khach_hang: 'KH02',
      ma_chu_san: null,
    });
    const active = await authService.getSessionState('TK_KH02');
    assert.equal(active.isLocked, false);
    assert.equal(active.user.role, 'Khach hang');
  } finally {
    authRepository.findAccountById = origFind;
  }
});

test('authMiddleware enforces live account state, role changes, and case-insensitive API detection', async () => {
  const origState = authService.getSessionState;
  try {
    assert.equal(authMiddleware._private.isApiRequest({ originalUrl: '/API/bookings' }), true);
    assert.equal(authMiddleware._private.isApiRequest({ originalUrl: '/api?x=1' }), true);
    assert.equal(authMiddleware._private.isApiRequest({ originalUrl: '/api-docs' }), false);

    // Locked account destroys session and returns 403 ACCOUNT_LOCKED
    authService.getSessionState = async () => ({
      isLocked: true,
      status: 'Bi khoa',
      user: { accountId: 'TK_1', role: 'Khach hang' },
    });
    let destroyed = false;
    let cleared = null;
    let jsonOut = null;
    let statusCode = 200;
    const req = {
      originalUrl: '/api/auth/me',
      session: { user: { accountId: 'TK_1', role: 'Khach hang' }, destroy(cb) { destroyed = true; cb(); } },
      app: { get: () => 'football.sid' },
    };
    const res = {
      locals: {},
      clearCookie(name, opts) { cleared = { name, opts }; },
      status(c) { statusCode = c; return this; },
      json(p) { jsonOut = p; return this; },
    };
    await authMiddleware.requireAuth(req, res, () => { throw new Error('should not call next'); });
    assert.equal(destroyed, true);
    assert.equal(cleared.name, 'football.sid');
    assert.equal(statusCode, 403);
    assert.equal(jsonOut.code, 'ACCOUNT_LOCKED');

    // Role downgrade refreshes req.user and denies requireRole('Chu san')
    authService.getSessionState = async () => ({
      isLocked: false,
      status: 'Hoat dong',
      user: { accountId: 'TK_2', role: 'Khach hang', customerId: 'KH01' },
    });
    let roleStatus = 200;
    let roleJson = null;
    const roleReq = {
      originalUrl: '/api/owners/dashboard',
      session: { user: { accountId: 'TK_2', role: 'Chu san', ownerId: 'CS01' } },
      app: { get: () => 'football.sid' },
    };
    const roleRes = {
      locals: {},
      status(c) { roleStatus = c; return this; },
      json(p) { roleJson = p; return this; },
    };
    await authMiddleware.requireRole('Chu san')(roleReq, roleRes, () => { throw new Error('should not call next'); });
    assert.equal(roleReq.user.role, 'Khach hang');
    assert.equal(roleStatus, 403);
    assert.equal(roleJson.code, 'FORBIDDEN');

    // _sessionUserVerified avoids duplicate getSessionState calls
    let calls = 0;
    authService.getSessionState = async () => { calls += 1; return null; };
    let nextCalled = false;
    await authMiddleware.requireAuth(
      { originalUrl: '/api/auth/me', _sessionUserVerified: true, user: { accountId: 'TK_3', role: 'Khach hang' } },
      { locals: {} },
      () => { nextCalled = true; },
    );
    assert.equal(nextCalled, true);
    assert.equal(calls, 0);

    // Deleted account returns 401 UNAUTHORIZED
    authService.getSessionState = async () => null;
    let delStatus = 200;
    let delJson = null;
    await authMiddleware.requireAuth(
      {
        originalUrl: '/api/auth/me',
        session: { user: { accountId: 'TK_GONE' }, destroy(cb) { cb(); } },
        app: { get: () => 'football.sid' },
      },
      {
        locals: {},
        clearCookie() {},
        status(c) { delStatus = c; return this; },
        json(p) { delJson = p; return this; },
      },
      () => { throw new Error('should not call next'); },
    );
    assert.equal(delStatus, 401);
    assert.equal(delJson.code, 'UNAUTHORIZED');

    // requireGuest allows malformed session without accountId and rejects valid session
    let guestNext = false;
    authMiddleware.requireGuest({ session: { user: {} }, originalUrl: '/dang-nhap' }, {}, () => { guestNext = true; });
    assert.equal(guestNext, true);
    let guestStatus = 200;
    let guestJson = null;
    authMiddleware.requireGuest(
      { session: { user: { accountId: 'TK_OK' } }, originalUrl: '/api/auth/login' },
      { status(c) { guestStatus = c; return this; }, json(p) { guestJson = p; return this; } },
      () => { throw new Error('should not call next'); },
    );
    assert.equal(guestStatus, 409);
    assert.equal(guestJson.code, 'ALREADY_AUTHENTICATED');

    // requireRole HTML passes 403 AppError to next
    authService.getSessionState = async () => ({
      isLocked: false,
      status: 'Hoat dong',
      user: { accountId: 'TK_4', role: 'Khach hang' },
    });
    let htmlErr = null;
    await authMiddleware.requireRole('Admin')(
      { originalUrl: '/admin', session: { user: { accountId: 'TK_4', role: 'Khach hang' } } },
      { locals: {} },
      (e) => { htmlErr = e; },
    );
    assert.equal(htmlErr.status, 403);
    assert.equal(htmlErr.code, 'FORBIDDEN');
  } finally {
    authService.getSessionState = origState;
  }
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
