const test = require('node:test');
const assert = require('node:assert/strict');
const bookingRepository = require('../../src/repositories/bookingRepository');
const pitchService = require('../../src/services/pitchService');
const bookingService = require('../../src/services/bookingService');
const {
  bookingStatusMeta,
  getCancellationState,
  normalizeBookingId,
  normalizeStatusFilter,
  paymentStatusMeta,
} = require('../../src/utils/booking');

test('normalizeBookingId accepts project booking ids', () => {
  assert.equal(normalizeBookingId(' ds121 '), 'DS121');
  assert.equal(normalizeBookingId('DS_BIG_00001'), 'DS_BIG_00001');
});

test('normalizeBookingId rejects unsafe ids', () => {
  assert.equal(normalizeBookingId('../DS001'), '');
  assert.equal(normalizeBookingId(''), '');
});

test('normalizeStatusFilter falls back to all', () => {
  assert.equal(normalizeStatusFilter('confirmed'), 'confirmed');
  assert.equal(normalizeStatusFilter('unknown'), 'all');
});

test('status metadata maps database values to Vietnamese labels', () => {
  assert.equal(bookingStatusMeta('Cho xac nhan').label, 'Chờ xác nhận');
  assert.equal(paymentStatusMeta('Da thanh toan').label, 'Đã thanh toán');
});

test('future unpaid booking can be cancelled', () => {
  const state = getCancellationState({
    ma_thanh_toan: 'TT01',
    ngay_dat: '2026-08-10',
    gio_bat_dau: '18:00',
    trang_thai_dat: 'Cho xac nhan',
    trang_thai_thanh_toan: 'Chua thanh toan',
  }, new Date(2026, 7, 6, 19, 0));

  assert.equal(state.allowed, true);
});

test('paid, cancelled or started booking cannot be cancelled', () => {
  const base = {
    ma_thanh_toan: 'TT01',
    ngay_dat: '2026-08-06',
    gio_bat_dau: '18:00',
    trang_thai_dat: 'Cho xac nhan',
    trang_thai_thanh_toan: 'Chua thanh toan',
  };

  const before = new Date(2026, 7, 5);
  assert.equal(getCancellationState({ ...base, trang_thai_dat: null }, before).allowed, false);
  assert.equal(getCancellationState(base, new Date('2026-08-06T10:59:59Z')).allowed, true);
  assert.equal(getCancellationState(base, new Date('2026-08-06T11:00:00Z')).allowed, false);
  assert.equal(getCancellationState({ ...base, ma_thanh_toan: null }, before).allowed, false);
  assert.equal(getCancellationState({ ...base, trang_thai_thanh_toan: null }, before).allowed, false);
  assert.equal(getCancellationState({ ...base, trang_thai_thanh_toan: 'Da thanh toan' }, before).allowed, false);
  assert.equal(getCancellationState({ ...base, trang_thai_dat: 'Da huy' }).allowed, false);
  assert.equal(getCancellationState(base, new Date(2026, 7, 6, 19, 0)).allowed, false);
});

test('createBooking maps only uq_dat_san_active_slot unique violations to TIME_SLOT_UNAVAILABLE', async () => {
  const origSelection = pitchService.getBookingSelection;
  const origCreate = bookingRepository.createBooking;
  const user = { role: 'Khach hang', customerId: 'KH01' };
  const input = { pitchId: 'S01', date: '2026-08-10', slotId: 'KG03' };

  pitchService.getBookingSelection = async () => ({
    pitch: { ma_san: 'S01' },
    slot: { ma_khung_gio: 'KG03' },
    selectedDate: '2026-08-10',
  });

  try {
    bookingRepository.createBooking = async () => {
      throw Object.assign(new Error('duplicate key value violates unique constraint "uq_dat_san_active_slot"'), {
        code: '23505',
        constraint: 'uq_dat_san_active_slot',
      });
    };
    await assert.rejects(
      bookingService.createBooking(input, user),
      (err) => err.status === 409 && err.code === 'TIME_SLOT_UNAVAILABLE',
    );

    bookingRepository.createBooking = async () => {
      throw Object.assign(new Error('duplicate key value violates unique constraint "dat_san_pkey"'), {
        code: '23505',
        constraint: 'dat_san_pkey',
      });
    };
    await assert.rejects(
      bookingService.createBooking(input, user),
      (err) => err.code === '23505' && err.constraint === 'dat_san_pkey',
    );

    bookingRepository.createBooking = async () => {
      throw Object.assign(new Error('duplicate key value violates unique constraint "thanh_toan_pkey"'), {
        code: '23505',
        constraint: 'thanh_toan_pkey',
      });
    };
    await assert.rejects(
      bookingService.createBooking(input, user),
      (err) => err.code === '23505' && err.constraint === 'thanh_toan_pkey',
    );

    bookingRepository.createBooking = async () => {
      throw Object.assign(new Error('duplicate key without constraint'), {
        code: '23505',
      });
    };
    await assert.rejects(
      bookingService.createBooking(input, user),
      (err) => err.code === '23505' && err.constraint === undefined,
    );

    bookingRepository.createBooking = async () => {
      throw Object.assign(new Error('San da duoc dat trong khung gio nay'), {
        code: 'BOOKING_FUNCTION_FAILED',
        functionMessage: 'San da duoc dat trong khung gio nay',
      });
    };
    await assert.rejects(
      bookingService.createBooking(input, user),
      (err) => err.status === 409 && err.code === 'TIME_SLOT_UNAVAILABLE',
    );
  } finally {
    pitchService.getBookingSelection = origSelection;
    bookingRepository.createBooking = origCreate;
  }
});

test('legacy invoices with inconsistent totals cannot advertise cancellation', () => {
  const row = {
    trang_thai_dat: 'Da xac nhan', trang_thai_thanh_toan: 'Chua thanh toan',
    ma_thanh_toan: 'TT1', ngay_dat: '2028-05-02', gio_bat_dau: '09:00', totalsValid: false,
  };
  const now = new Date('2028-05-01T12:00:00Z');
  assert.equal(getCancellationState(row, now).allowed, false);
  assert.equal(getCancellationState({ ...row, totalsValid: true }, now).allowed, true);
});
