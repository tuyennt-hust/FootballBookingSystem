const test = require('node:test');
const assert = require('node:assert/strict');
const { historyContext, bookingTime } = require('../../src/utils/customerHistory');

test('history pagination keeps boundaries and a bounded neighbourhood with filtered GET links', () => {
  const { historyPages, historyUrl } = historyContext({
    time: 'past', status: 'confirmed', payment: 'paid', q: 'Bách Khoa', from: '2025-01-01', to: '2026-12-31',
  });
  assert.deepEqual(historyPages({ page: 1, totalPages: 3 }), [1, 2, 3]);
  assert.deepEqual(historyPages({ page: 1, totalPages: 628 }), [1, 2, 3, null, 628]);
  assert.deepEqual(historyPages({ page: 314, totalPages: 628 }), [1, null, 313, 314, 315, null, 628]);
  assert.deepEqual(historyPages({ page: 628, totalPages: 628 }), [1, null, 626, 627, 628]);
  assert.equal(historyPages({ page: 1234, totalPages: 100000 }).length, 7);
  assert.equal(historyUrl({ page: 315 }),
    '/lich-su-dat-san?time=past&status=confirmed&payment=paid&q=B%C3%A1ch+Khoa&from=2025-01-01&to=2026-12-31&page=315');
});

test('history links preserve literal Vietnamese searches, reject invalid controls and date ranges', () => {
  const ctx = historyContext({ q: '  Bách    Khoa %_'.normalize('NFD'), time: 'past', page: '3', from: '2028-02-29' });
  assert.deepEqual(ctx.errors, {});
  assert.equal(ctx.filters.q, 'Bách Khoa %_');
  const url = new URL(ctx.historyUrl({ page: 2 }), 'http://localhost');
  assert.equal(url.pathname, '/lich-su-dat-san');
  assert.equal(url.searchParams.get('q'), 'Bách Khoa %_');
  assert.equal(url.searchParams.get('page'), '2');
  assert.equal(url.searchParams.get('time'), 'past');
  assert.equal(url.searchParams.get('from'), '2028-02-29');
  assert.ok(historyContext({ from: '2027-02-29' }).errors.from);
  assert.ok(historyContext({ from: '2028-01-02', to: '2028-01-01' }).errors.to);
  assert.ok(historyContext({ q: 'abc\0' }).errors.q);
  assert.equal(historyContext({ page: '2x', returnTo: '//evil' }).historyUrl(), '/lich-su-dat-san');
});

test('Vietnam slots include exact start and exclude exact end, pending expires at start', () => {
  for (const date of ['2027-01-01','2028-02-29','2028-03-01','2028-05-01']) {
    const row = { ngay_dat: date, gio_bat_dau: '00:00', gio_ket_thuc: '01:00', trang_thai_dat: 'Da xac nhan' };
    const at = (ms) => bookingTime(row, new Date(Date.parse(date + 'T00:00:00+07:00') + ms));
    assert.equal(at(-1).timeHeading, 'Ca ngày mai');
    assert.equal(at(-1).timeKey, 'future');
    assert.equal(at(0).timeKey, 'active');
    assert.equal(at(3599999).timeKey, 'active');
    assert.equal(at(3600000).timeKey, 'past');
    assert.equal(at(3600001).timeKey, 'past');
    row.trang_thai_dat = 'Cho xac nhan';
    assert.equal(at(-1).timeKey, 'future');
    assert.equal(at(0).timeKey, 'expired');
    row.trang_thai_dat = null;
    assert.equal(at(-1).timeKey, 'unknown');
    row.trang_thai_dat = 'Da huy';
    assert.equal(at(-1).timeKey, 'cancelled');
  }
});

test('history renders a single featured result and keeps the page bounded to eight', async t => {
  const repository = require('../../src/repositories/customerHistory');
  const service = require('../../src/services/bookingService');
  const user = { role: 'Khach hang', customerId: 'KH01' };
  const rows = Array.from({ length: 8 }, (_, i) => ({
    total: 9, loai_san: '5 nguoi', ma_dat_san: 'DS00' + i, ngay_dat: '2099-01-01', gio_bat_dau: '08:00', gio_ket_thuc: '09:00',
    trang_thai_dat: 'Cho xac nhan', ma_thanh_toan: i ? null : 'TT01', trang_thai_thanh_toan: 'Chua thanh toan',
    tong_tien: '120000', tong_tien_san: '120000', tong_tien_dich_vu: '0', totalsValid: true,
  }));
  const find = t.mock.method(repository, 'historyRows', async ({ customerId }) => {
    assert.equal(customerId, 'KH01');
    return rows;
  });
  const data = await service.historyPage({ customerId: 'KH02' }, user);
  assert.equal(data.featured.ma_dat_san, 'DS000');
  assert.equal(data.featured.paymentStatus.label, 'Chưa thể thanh toán');
  assert.equal(data.bookings.length, 7);
  assert.equal(data.bookings[0].tong_tien, null);
  assert.equal(data.bookings[0].paymentStatus.label, 'Chưa có hóa đơn');
  assert.equal(data.pagination.totalPages, 2);
  assert.equal((await service.historyPage({ page: '3' }, user)).featured, null);
  assert.equal((await service.historyPage({ time: 'past', q: 'DS' }, user)).bookings.length, 8);
  await service.historyPage({ to: '0000-12-31' }, user);
  await assert.rejects(service.historyPage({}, { role: 'Admin' }), { code: 'CUSTOMER_REQUIRED' });
  assert.equal(find.mock.callCount(), 3);
});
