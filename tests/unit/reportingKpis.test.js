const test = require('node:test');
const assert = require('node:assert/strict');
const { bookingDistribution } = require('../../src/utils/reportingKpis');

test('status drill-down never changes the base distribution', () => {
  const base = { total: 120, confirmed: 92, pending: 10, cancelled: 18 };
  const expected = {
    total: 120, confirmed: { count: 92, rate: 76.67 },
    pending: { count: 10, rate: 8.33 }, cancelled: { count: 18, rate: 15 },
  };
  for (const status of ['Da huy', 'Cho xac nhan', 'Da xac nhan', undefined]) {
    assert.deepEqual(bookingDistribution({ ...base, status }), expected);
  }
});

test('no bookings is different from bookings with no cancellations', () => {
  const zero = { total: 0, confirmed: 0, pending: 0, cancelled: 0 };
  for (const key of ['confirmed', 'pending', 'cancelled']) {
    assert.equal(bookingDistribution(zero)[key].rate, null);
  }
  assert.equal(bookingDistribution({ ...zero, total: 100, confirmed: 100 }).cancelled.rate, 0);
  assert.equal(bookingDistribution({ ...zero, total: 32, pending: 1 }).pending.rate, 3.13);
});
