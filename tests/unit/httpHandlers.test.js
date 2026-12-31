const test = require('node:test');
const assert = require('node:assert/strict');
const admin = require('../../src/controllers/adminController');
const service = require('../../src/services/adminService');
const payment = require('../../src/controllers/paymentController');
const payments = require('../../src/services/paymentService');
const AppError = require('../../src/utils/AppError');
const { asyncHandler } = require('../../src/utils/httpHandlers');

function exchange() {
  const events = [];
  const req = {
    session: { user: { role: 'Admin' }, save(done) { events.push('save'); done(); } },
    params: {}, query: {}, body: {},
  };
  const res = {
    status(code) { events.push(code); return this; },
    json(body) { events.push(body); },
    render(view, locals) { events.push({ view, locals }); },
    redirect(path) { events.push(path); },
  };
  return { req, res, events, next: error => events.push(error) };
}

for (const rejected of [false, true]) {
  test('terminal handler forwards one ' + (rejected ? 'rejection' : 'synchronous exception'), async () => {
    const { req, res, events, next } = exchange();
    const failure = new Error('failed');
    const handler = asyncHandler(() => {
      if (rejected) return Promise.reject(failure);
      throw failure;
    });
    await handler(req, res, next);
    assert.deepEqual(events, [failure]);
  });
}

test('admin page passes the original query and user and includes EJS metadata', async t => {
  const { req, res, events, next } = exchange();
  const data = { accounts: [], pagination: { page: 1 } };
  const read = t.mock.method(service, 'getAccounts', async () => data);
  await admin.accountsPage(req, res, next);
  assert.deepEqual(read.mock.calls[0].arguments, [req.query, req.session.user]);
  assert.deepEqual(events, [{ view: 'admin/accounts', locals: {
    title: 'Quản lý tài khoản', pageDescription: 'Khóa, mở khóa và theo dõi tài khoản hệ thống.', ...data,
  } }]);
});

test('area creation returns one 201 JSON response or saves flash before redirect', async t => {
  const row = { ten_khu_vuc: 'Hà Nội', ma_khu_vuc: 'KV1' };
  t.mock.method(service, 'createArea', async () => row);
  const { req, res, events, next } = exchange();
  await admin.apiCreateArea(req, res, next);
  assert.deepEqual(events, [201, { success: true, data: row }]);
  events.length = 0;
  await admin.createArea(req, res, next);
  assert.deepEqual(events, ['save', '/admin/khu-vuc']);
  assert.deepEqual(req.session.flash, { type: 'success', message: 'Đã thêm khu vực Hà Nội (KV1).' });
});

test('invalid area ID is rejected before mutation for web and JSON', async () => {
  const { req, res, events, next } = exchange();
  await admin.apiUpdateArea(req, res, next);
  assert.equal(events.length, 1);
  assert.equal(events[0].code, 'INVALID_AREA_ID');
  req.params.areaId = '?';
  events.length = 0;
  await admin.updateArea(req, res, next);
  assert.deepEqual(events, ['save', '/admin/khu-vuc']);
  assert.deepEqual(req.session.flash, { type: 'warning', message: 'Mã khu vực không hợp lệ.' });
});

test('warning flash save failure reaches Express without redirecting or retrying', async t => {
  const { req, res, events, next } = exchange();
  const failure = new Error('store failed');
  req.session.save = done => { events.push('save'); done(failure); };
  t.mock.method(service, 'deleteArea', async () => { throw new AppError('busy', 409, 'AREA_IN_USE'); });
  await admin.deleteArea(req, res, next);
  assert.deepEqual(events, ['save', failure]);
});

test('admin server failure forwards the original error without flash or response', async t => {
  const { req, res, events, next } = exchange();
  const failure = new Error('unavailable');
  t.mock.method(service, 'createArea', async () => { throw failure; });
  await admin.createArea(req, res, next);
  assert.deepEqual(events, [failure]);
  assert.equal(req.session.flash, undefined);
});

test('invoice presentation uses the successful mutation snapshot and never follows a rejection', async t => {
  const { req, res, events, next } = exchange();
  req.session.user = { role: 'Khach hang', customerId: 'KH1' };
  req.params.bookingId = 'DS1';
  const failure = new Error('rejected');
  let reject = false;
  t.mock.method(payments, 'pay', async (id, user) => {
    assert.equal(id, 'DS1');
    assert.equal(user, req.session.user);
    if (reject) throw failure;
    events.push('paid');
    return snapshot;
  });
  const snapshot = { invoice: { id: 'DS1' }, services: [] };
  t.mock.method(payments, 'presentInvoice', async bundle => {
    assert.equal(bundle, snapshot);
    events.push('read');
    return bundle.invoice;
  });
  await payment.apiPay(req, res, next);
  assert.deepEqual(events, ['paid', 'read', { success: true, data: { id: 'DS1' } }]);
  reject = true;
  events.length = 0;
  await payment.apiPay(req, res, next);
  assert.deepEqual(events, [failure]);
});
