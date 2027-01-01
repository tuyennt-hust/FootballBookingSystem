const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('../../src/services/ownerService');

const owner = { role: 'Chu san', ownerId: 'CS01' };

test('after closing, overview uses tomorrow’s first real slot but today’s reconciled amount', async t => {
  const models = require('../../src/repositories/ownerOperationsRepository');
  t.mock.method(require('../../src/repositories/ownerRepository'), 'readClock',
    async () => '2028-12-31 22:00:00');
  t.mock.method(models, 'readDay', async (id, date) => ({
    pitches: [{ ma_san: 'S01', operational: true }, { ma_san: 'S02', trang_thai: 'Bao tri' }],
    slots: [{ ma_khung_gio: 'KG01', start: '07:15', stage: date === '2029-01-01' ? 'future' : 'past' }],
    bookings: [],
  }));
  t.mock.method(models, 'readFinancialDay', async (id, date) => {
    assert.deepEqual([id, date], ['CS01', '2028-12-31']);
    return { paid_revenue: '999999999999999.99', exceptions: 1, valid: 5 };
  });
  t.mock.method(models, 'readPending', async () => []);
  const result = await service.getOverview(owner);
  assert.equal(result.current, undefined);
  assert.equal(result.upcoming.start, '07:15');
  assert.equal(result.upcomingDate, '2029-01-01');
  assert.deepEqual(result.upcoming.cells.map(c => c.state), ['available', 'maintenance']);
  assert.equal(result.financial.paid_revenue, '999999999999999.99');
  assert.equal(result.pendingCount, 0);
});

test('schedule retains booking context and filters against the owner’s operational day', async t => {
  const models = require('../../src/repositories/ownerOperationsRepository');
  t.mock.method(require('../../src/repositories/ownerRepository'), 'readClock',
    async () => '2028-03-01 08:00:00');
  t.mock.method(models, 'readDay', async (id, date, clock, pitch) => {
    assert.deepEqual([id, date, clock, pitch], ['CS01', '2028-03-01', '2028-03-01 08:00:00', 'S01']);
    return {
      pitches: [{ ma_san: 'S01', operational: true }, { ma_san: 'S02', operational: true }],
      slots: [
        { ma_khung_gio: 'KG01', stage: 'past' },
        { ma_khung_gio: 'KG02', stage: 'current' },
        { ma_khung_gio: 'KG03', stage: 'future' },
      ],
      bookings: [
        { ma_san: 'S01', ma_khung_gio: 'KG01', state: 'ended' },
        { ma_san: 'S01', ma_khung_gio: 'KG02', state: 'confirmed', ma_dat_san: 'DS03' },
        { ma_san: 'S01', ma_khung_gio: 'KG03', state: 'unknown' },
      ],
    };
  });
  const query = { ownerId: 'CS02', pitch: 'S01' };
  const result = await service.getSchedule(query, owner);
  assert.equal(result.previous, '2028-02-29');
  assert.deepEqual(result.slots.map(slot => slot.cells.map(c => c.state)), [['expired'], ['ongoing'], ['review']]);
  const filtered = await service.getSchedule({ ...query, status: 'ongoing' }, owner);
  assert.equal(filtered.slots.length, 1);
  assert.equal(filtered.slots[0].cells[0].booking.ma_dat_san, 'DS03');
});

test('owner operations reject unauthorized reads and malformed schedule input', async () => {
  for (const user of [null, { role: 'Admin' }, { role: 'Khach hang', ownerId: 'CS01' }]) {
    await assert.rejects(service.getSchedule({ ownerId: 'CS01' }, user), { status: 403 });
    await assert.rejects(service.getOverview(user), { status: 403 });
  }
  for (const query of [{ date: '2026-02-29' }, { pitch: ['S01', 'S02'] }, { status: 'constructor' }]) {
    await assert.rejects(service.getSchedule(query, owner), { status: 400 });
  }
});
