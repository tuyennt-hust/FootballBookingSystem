const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('../../src/services/authService');
const repo = require('../../src/repositories/authRepository');
const security = require('../../src/middlewares/securityMiddleware');
const middleware = require('../../src/middlewares/authMiddleware');
const { redactText } = require('../../src/utils/logger');

test('log redaction recognizes every password form field', () => {
  for (const field of ['currentPassword', 'newPassword', 'confirmPassword']) {
    assert(!redactText(JSON.stringify({ [field]: 'sentinel' })).includes('sentinel'));
  }
});

const account = {
  ma_tai_khoan: 'TK1', ma_khach_hang: 'KH1', vai_tro: 'Khach hang',
  ho_va_ten: 'Nguyễn Hạ', sdt: '0901234567', trang_thai: 'Hoat dong',
  mat_khau: 'legacy',
};

test('password change checks policy and limits repeated failures without writing', async t => {
  t.mock.method(repo, 'findAccountById', async () => account);
  t.mock.method(repo, 'changePasswordAndRevoke', assert.fail);
  const { user, credentialVersion } = await service.getSessionState('TK1');
  const update = (currentPassword, newPassword, confirmPassword = newPassword) =>
    service.changePassword(user, credentialVersion, { currentPassword, newPassword, confirmPassword });
  await assert.rejects(update('legacy', 'á'.repeat(37)), { code: 'INVALID_PASSWORD' });
  await assert.rejects(update('legacy', 'change', 'other'), { code: 'PASSWORD_MISMATCH' });
  await assert.rejects(update('legacy', 'legacy'), { code: 'PASSWORD_REUSED' });
  for (let i = 0; i < 5; i++) {
    await assert.rejects(update('incorrect', 'change'), { code: 'WRONG_PASSWORD' });
  }
  await assert.rejects(update('incorrect', 'change'), { status: 429 });
});

test('customer edits validate Unicode names, phone, stale data and server identity', async t => {
  const user = service._private.toSessionUser(account);
  const form = { fullName: ' Đỗ   Ánh ', phone: '09012345678', accountId: 'TK2', role: 'Admin',
    profileVersion: service.profileVersion(user) };
  const save = t.mock.method(repo, 'saveProfile', async () => true);
  for (const invalid of [{ fullName: ' ' }, { phone: ['0900000000'] }, { phone: '123' }]) {
    await assert.rejects(service.updateProfile(user, 'v', { ...form, ...invalid }), { status: 422 });
  }
  await assert.rejects(service.updateProfile({ ...user, phone: '0900000123' }, 'v', form), { status: 409 });
  assert.equal(save.mock.callCount(), 0);
  const result = await service.updateProfile(user, 'v', form);
  assert.equal(result.user.fullName, 'Đỗ Ánh');
  assert.equal(result.user.role, 'Khach hang');
  assert.equal(result.user.accountId, 'TK1');
  assert.equal(save.mock.callCount(), 1);
});

test('a stale session written back after credential rotation cannot authorize', async t => {
  const row = { ...account };
  t.mock.method(repo, 'findAccountById', async () => row);
  const { user, credentialVersion } = await service.getSessionState('TK1');
  assert.equal('credentialVersion' in user, false);
  row.mat_khau = 'rotated';
  const req = {
    session: { user, credentialVersion, destroy(cb) { cb(); } },
    originalUrl: '/api/auth/me', app: { get: () => 'sid' },
  };
  const res = {
    locals: {}, clearCookie() {}, status(code) { this.code = code; return this; }, json() {},
  };
  await middleware.requireAuth(req, res, assert.fail);
  assert.equal(res.code, 401);
});

test('summary is private even with mixed-case routes, static assets remain cacheable', () => {
  assert.equal(security._private.isSensitivePath('/API/Customers/Summary'), true);
  assert.equal(security._private.isSensitivePath('/images/pitch.webp'), false);
});

test('only explicit active status can authenticate or authorize', async t => {
  for (const trang_thai of [null, 'unknown']) {
    const find = async () => ({ ...account, trang_thai });
    t.mock.method(repo, 'findAccountById', find);
    t.mock.method(repo, 'findAccountByUsername', find);
    assert.equal((await service.getSessionState('TK1')).isLocked, true);
    await assert.rejects(service.authenticate({ username: 'test', password: 'legacy' }), { status: 403 });
    t.mock.restoreAll();
  }
});
