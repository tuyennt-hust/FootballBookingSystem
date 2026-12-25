const test = require('node:test');
const assert = require('node:assert/strict');
const { clearSessionCookie, getSessionCookieOptions, safeRedirectPath } = require('../../src/utils/session');

test('safeRedirectPath accepts an internal path', () => {
  assert.equal(safeRedirectPath('/san-bong?page=2', '/'), '/san-bong?page=2');
});

test('safeRedirectPath rejects an absolute external URL', () => {
  assert.equal(safeRedirectPath('https://example.com', '/'), '/');
});

test('safeRedirectPath rejects protocol-relative and backslash paths', () => {
  assert.equal(safeRedirectPath('//example.com', '/tai-khoan'), '/tai-khoan');
  assert.equal(safeRedirectPath('/\\example.com', '/tai-khoan'), '/tai-khoan');
});

test('session cookie options enforce httpOnly, sameSite lax, path /, and secure in production', () => {
  assert.deepEqual(getSessionCookieOptions({ nodeEnv: 'development' }), {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: false,
  });
  assert.deepEqual(getSessionCookieOptions({ nodeEnv: 'production' }), {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: true,
  });

  let cleared = null;
  clearSessionCookie(
    { app: { get: () => 'custom.sid' } },
    { clearCookie(name, opts) { cleared = { name, opts }; } },
    { nodeEnv: 'production', session: { cookieName: 'football.sid' } },
  );
  assert.deepEqual(cleared, {
    name: 'custom.sid',
    opts: { path: '/', httpOnly: true, sameSite: 'lax', secure: true },
  });

  let fallbackCleared = null;
  clearSessionCookie(
    {},
    { clearCookie(name, opts) { fallbackCleared = { name, opts }; } },
    { nodeEnv: 'test', session: { cookieName: 'env.sid' } },
  );
  assert.equal(fallbackCleared.name, 'env.sid');

  let defaultCleared = null;
  clearSessionCookie(
    {},
    { clearCookie(name, opts) { defaultCleared = { name, opts }; } },
    { nodeEnv: 'test', session: {} },
  );
  assert.equal(defaultCleared.name, 'football.sid');
});
