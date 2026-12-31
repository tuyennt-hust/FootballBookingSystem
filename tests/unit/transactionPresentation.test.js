const { test } = require('node:test');
const assert = require('node:assert/strict');
const { transactionState, money, readReview } = require('../../src/utils/transaction');
const groupServices = require('../../src/utils/serviceGroups');

const booking = { trang_thai_dat: 'Da xac nhan', canCancel: true };
const invoice = {
  ma_thanh_toan: 'TT1', trang_thai_thanh_toan: 'Chua thanh toan',
  tong_tien_san: 0.48, tong_tien_dich_vu: 0, tong_tien: 0.48, totalsValid: true,
};

test('pending and settled states cannot pay, cancellation is not a debt', () => {
  const state = status => transactionState({ ...booking, trang_thai_dat: status }, invoice);
  assert(state('Da xac nhan').canPay);
  assert.equal(state('Cho xac nhan').payment, 'Chưa thể thanh toán');
  assert(!state('Cho xac nhan').canPay);
  assert(!state(null).canCancel);
  assert(state('Da huy').needsReview);
  const cancelled = transactionState({ ...booking, trang_thai_dat: 'Da huy' },
    { ...invoice, tong_tien_san: 0, tong_tien: 0, totalsValid: false });
  assert.equal(cancelled.payment, 'Không cần thanh toán');
  assert(!cancelled.paid && !cancelled.canCancel && !cancelled.canPay);
  const paid = transactionState(booking, { ...invoice, trang_thai_thanh_toan: 'Da thanh toan' });
  assert(paid.paid && !paid.canEdit && !paid.canPay && !paid.canCancel);
});

test('unknown and corrupt amounts never become zero or enable writes', () => {
  for (const value of [null, undefined, '', 'NaN', NaN, Infinity, false]) {
    assert.equal(money(value), 'Cần kiểm tra');
    const state = transactionState(booking, { ...invoice, tong_tien: value });
    assert(state.needsReview && !state.canPay && !state.canCancel && !state.canEdit);
  }
  assert.equal(transactionState(booking, null).canCancel, false);
  assert(transactionState(booking, { ...invoice, trang_thai_thanh_toan: null }).needsReview);
  assert.match(money(0.48), /^0,48/);
});

test('web confirmations require explicit consent, price and revision', () => {
  const valid = { confirmed: '1', expectedTotal: '0.48', expectedVersion: '735' };
  assert.deepEqual(readReview(valid), { total: 0.48, version: '735' });
  for (const change of [{ confirmed: '' }, { expectedVersion: [] }, { expectedTotal: '1e2' }, { expectedTotal: '0.001' }]) {
    assert.throws(() => readReview({ ...valid, ...change }), { status: 409 });
  }
});

test('a missing line amount invalidates its entire service subtotal', () => {
  const line = { ma_dich_vu: 'DV01', so_luong: 1, thanh_tien: 10000 };
  const [group] = groupServices([line, { ...line, thanh_tien: null }, line]);
  assert.equal(group.quantity, 3);
  assert.equal(group.amount, null);
  assert.equal(money(group.amount), 'Cần kiểm tra');
});

test('long invoices keep one accessible copy of each historical rate', async () => {
  const view = require('node:path').join(__dirname, '../../views/partials/transaction-cost.ejs');
  for (const count of [1, 2, 3, 4, 44]) {
    const groups = groupServices(Array.from({ length: count }, (_, i) => ({
      ma_dich_vu: 'DV01', ten_dv: 'Nước suối', so_luong: 1, don_gia: i + 1, thanh_tien: i + 1,
    })));
    const html = await require('ejs').renderFile(view, {
      booking, invoice, groups, money, path: '/dat-san/DS1', state: { canEdit: true },
    });
    assert.equal(html.includes('aria-controls="tx-services"'), count > 3);
    assert.equal(html.match(/id="tx-services"/g).length, 1);
    assert.equal(html.match(/1 × /g).length, count);
    assert.match(html, /aria-label="Xóa dịch vụ Nước suối"/);
  }
});
