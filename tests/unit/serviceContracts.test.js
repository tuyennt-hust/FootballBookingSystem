const test = require('node:test');
const assert = require('node:assert/strict');
const admin = require('../../src/services/adminService');
const booking = require('../../src/services/bookingService');
const customer = require('../../src/services/customerService');
const payment = require('../../src/services/paymentService');
const admins = require('../../src/repositories/adminRepository');
const bookings = require('../../src/repositories/bookingRepository');
const customers = require('../../src/repositories/customerRepository');
const payments = require('../../src/repositories/paymentRepository');

const manager = { role: 'Admin', accountId: 'TK1' };
const client = { role: 'Khach hang', customerId: 'KH1' };

test('admin search normalizes text and reissues an out-of-range account page only for nonempty results', async t => {
  const find = t.mock.method(admins, 'findAccounts', async () => ({ rows: [], total: 13 }));
  const result = await admin.getAccounts({ page: '3x', q: '  Sân   cỏ ', role: 'Admin', status: false }, manager);
  const filters = { q: 'Sân cỏ', role: 'Admin', status: '' };
  assert.deepEqual(find.mock.calls.map(call => call.arguments[0]),
    [24, 12].map(offset => ({ ...filters, limit: 12, offset })));
  assert.deepEqual(result.filters, filters);
  assert.deepEqual(result.pagination, { page: 2, pageSize: 12, totalItems: 13, totalPages: 2 });
});

test('empty admin invoice page retains the requested page and drops unsupported status', async t => {
  t.mock.method(admins, 'findInvoices', async () => ({ rows: [], total: 0 }));
  const result = await admin.getInvoices({ status: 'unknown', page: 8 }, manager);
  assert.deepEqual(result.filters, { status: '' });
  assert.deepEqual(result.invoices, []);
  assert.deepEqual(result.pagination, { page: 8, pageSize: 12, totalItems: 0, totalPages: 1 });
});

test('admin checks authorization and self-protection before status validation and writes', async t => {
  const find = t.mock.method(admins, 'findAccountById', async () => ({ vai_tro: 'Admin' }));
  const write = t.mock.method(admins, 'updateAccountStatus', assert.fail);
  await assert.rejects(admin.setAccountStatus('TK1', '', client), { code: 'ADMIN_REQUIRED' });
  await assert.rejects(admin.setAccountStatus(' TK1 ', '', manager), { code: 'CANNOT_LOCK_SELF', status: 409 });
  await assert.rejects(admin.setAccountStatus('TK2', '?', manager), { code: 'INVALID_ACCOUNT_STATUS' });
  await assert.rejects(admin.setAccountStatus('TK2', 'Bi khoa', manager), { code: 'ADMIN_STATUS_PROTECTED' });
  assert.equal(find.mock.callCount(), 1);
  assert.equal(write.mock.callCount(), 0);
});

test('area validation precedes mutation and missing area keeps the Vietnamese 404', async t => {
  const update = t.mock.method(admins, 'updateArea', async () => null);
  await assert.rejects(admin.updateArea('?', {}, manager), { code: 'INVALID_AREA_ID' });
  for (const name of [undefined, null, '', '   ', false, 0]) {
    await assert.rejects(admin.updateArea('KV1', { name }, manager), { code: 'INVALID_AREA_NAME' });
  }
  await assert.rejects(admin.updateArea(' kv1 ', { name: ' Hà   Nội ', district: ' Ba Đình ' }, manager),
    { name: 'AppError', code: 'AREA_NOT_FOUND', status: 404, message: 'Không tìm thấy khu vực.' });
  assert.deepEqual(update.mock.calls.map(c => c.arguments[0]), [{ areaId: 'KV1', name: 'Hà Nội', district: 'Ba Đình' }]);
});

test('admin translates duplicate data but propagates unexpected repository errors by identity', async t => {
  const failure = new Error('fixture');
  t.mock.method(admins, 'deleteArea', async () => { throw failure; });
  await assert.rejects(admin.deleteArea('KV1', manager), e => e === failure);
  failure.code = '23505';
  await assert.rejects(admin.deleteArea('KV1', manager), { status: 409, code: 'DUPLICATE_DATA' });
});

test('customer-only services reject before repository calls with domain-specific messages', async t => {
  const reads = [
    t.mock.method(bookings, 'findCustomerBookings', assert.fail),
    t.mock.method(customers, 'getSummary', assert.fail),
    t.mock.method(payments, 'addService', assert.fail),
  ];
  for (const user of [null, manager, { ...client, role: 'Chu san' }, { role: client.role }, { ...client, customerId: 0 }]) {
    const error = { name: 'AppError', code: 'CUSTOMER_REQUIRED', status: 403 };
    await assert.rejects(customer.getSummary(user), { ...error, message: 'Chức năng này chỉ dành cho khách hàng.' });
    await assert.rejects(booking.getBookingHistory({}, user), {
      ...error, message: 'Chỉ tài khoản khách hàng mới có thể sử dụng chức năng đặt sân.',
    });
    await assert.rejects(payment.addService('?', {}, user), {
      ...error, message: 'Chỉ tài khoản khách hàng mới có thể sử dụng chức năng thanh toán.',
    });
  }
  for (const read of reads) assert.equal(read.mock.callCount(), 0);
});

test('service quantities reject partial numbers and retain customer scope', async t => {
  const write = t.mock.method(payments, 'addService', async data => data);
  for (const quantity of [null, false, 0, ' ', 'oops', '2x', 21]) {
    await assert.rejects(payment.addService('DS1', { serviceId: 'DV1', quantity }, client),
      { code: 'INVALID_SERVICE_QUANTITY', status: 422 });
  }
  const result = await payment.addService(' ds1 ', { serviceId: ' dv1 ', quantity: '2', customerId: 'KH2' }, client);
  assert.deepEqual(result, { bookingId: 'DS1', serviceId: 'DV1', quantity: 2, customerId: 'KH1' });
  assert.equal(write.mock.callCount(), 1);
});
