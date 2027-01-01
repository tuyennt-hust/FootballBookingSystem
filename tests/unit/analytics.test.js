const test = require('node:test');
const assert = require('node:assert/strict');
const { filters, getReport } = require('../../src/services/analyticsService');

test('calendar boundaries and closed analytics filter contract', () => {
  assert.equal(filters({ from: '2024-02-29', to: '2024-02-29' }).from, '2024-02-29');
  for (const query of [{ from: '2023-02-29' }, { to: ['2025-01-01'] },
    { from: '2025-01-01', to: '2024-12-31' }, { ownerId: 'CS02' },
    { basis: 'paid', detail: 'cancelled' }, { page: '2' }, { basis: 'created' },
    { detail: 'all', page: '-1' }, { from: '2020-01-01', to: '2025-01-01' }]) {
    assert.throws(() => filters(query), { status: 400 });
  }
});

test('no report for customer, anonymous or owner without scope', async () => {
  for (const user of [null, { role: 'Khach hang' }, { role: 'Chu san' }]) {
    await assert.rejects(getReport(user, {}), { status: 403 });
  }
});
