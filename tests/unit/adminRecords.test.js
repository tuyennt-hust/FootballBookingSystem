const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('../../src/services/adminRecordsService');
const records = require('../../src/repositories/adminRecordsRepository');
const admin = { role: 'Admin' };

test('admin inspection validates role, IDs, dates and filters before reading', async () => {
  for (const user of [null, { role: 'Chu san' }, { role: 'Khach hang' }]) {
    await assert.rejects(service.getList('invoices', {}, user), { status: 403 });
    await assert.rejects(service.getDetail('bookings', 'DS01', {}, user), { status: 403 });
  }
  for (const query of [{ date: '2027-02-29' }, { dateFrom: '2027-02-01', dateTo: '2027-01-31' },
    { q: ['foo'] }, { finance: 'constructor' }, { sort: 'DESC; SELECT' }]) {
    await assert.rejects(service.getList('invoices', query, admin), { status: 400 });
  }
  await assert.rejects(service.getDetail('pitches', '../foo', {}, admin), { status: 400 });
});

test('inspection clamps a stale page and preserves only allowed filters on round trip', async t => {
  t.mock.method(records, 'list', async () => ({ rows: [], total: 14 }));
  const page = await service.getList('invoices', {
    q: 'A & B', page: '20', finance: 'unpaid', back: 'https://invalid.test', date: '2028-02-29',
  }, admin);
  assert.equal(page.pagination.page, 2);
  const link = page.detailUrl('DS803');
  assert.equal(link, '/admin/hoa-don/DS803?q=A+%26+B&finance=unpaid&dateFrom=2028-02-29&dateTo=2028-02-29&page=2');
  assert.equal(page.back, link.replace('/DS803', ''));
});
