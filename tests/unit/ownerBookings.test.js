const test = require('node:test');
const assert = require('node:assert/strict');
const owner = require('../../src/services/ownerService');
const { bookingOrigin, bookingUrl, lifecycle } = require('../../src/utils/ownerBookings');

const user = { role: 'Chu san', ownerId: 'CS01' };

test('owner list rejects ambiguous, malformed and reversed filters before reading', async () => {
  for (const query of [
    { q: ['DS01', 'DS02'] }, { q: 'X'.repeat(101) }, { pitch: 'S'.repeat(21) },
    { date: '2027-02-29' }, { dateFrom: '2027-12-01', dateTo: '2027-11-01' },
    { status: 'constructor' }, { time: 'tomorrow' }, { finance: 'none' }, { page: '1e9' },
  ]) {
    await assert.rejects(owner.getBookingList(query, user), { status: 400 });
  }
});

test('detail origin keeps local filters only on known owner pages', () => {
  const list = bookingUrl({ status: 'all', q: 'Minh & Sơn', finance: 'paid' }, 2);
  assert.equal(list, '/chu-san/don-dat-san?q=Minh+%26+S%C6%A1n&finance=paid&page=2');
  assert.equal(bookingOrigin(list), list);
  const schedule = '/chu-san/lich-san?date=2027-01-02&pitch=S01';
  assert.equal(bookingOrigin(schedule), schedule);
  assert.equal(bookingOrigin('/chu-san'), '/chu-san');
  for (const back of [null, [], '//host', '/chu-san/../admin', '/chu-san/lich-san#bad']) {
    assert.equal(bookingOrigin(back), '');
  }
});

test('legacy lifecycle distinguishes known events with no time from absent events', () => {
  const legacy = { trang_thai_dat: 'Da xac nhan', trang_thai_thanh_toan: 'Da thanh toan' };
  assert.deepEqual(lifecycle(legacy).map(item => item.time), [null, null, null]);
  const cancelled = lifecycle({ trang_thai_dat: 'Da huy', thoi_diem_huy: new Date('2027-01-01T17:00:12Z') });
  assert.deepEqual(cancelled.map(item => item.label), ['Tạo đơn', 'Đã hủy']);
  assert.equal(cancelled[1].time, '00:00:12 02/01/2027');
});
