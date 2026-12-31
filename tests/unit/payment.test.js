const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeQuantity,
  normalizeServiceId,
  paymentActionState,
  serviceIcon,
} = require('../../src/utils/payment');

test('normalizeServiceId accepts project service ids and rejects unsafe values', () => {
  assert.equal(normalizeServiceId(' dv01 '), 'DV01');
  assert.equal(normalizeServiceId('../DV01'), '');
});

test('normalizeQuantity accepts 1..20 and rejects invalid quantity', () => {
  assert.equal(normalizeQuantity(1), 1);
  assert.equal(normalizeQuantity(' 001 '), 1);
  assert.equal(normalizeQuantity(' 20 '), 20);
  for (const invalid of [null, undefined, '', '  ', false, true, [2], {}, 1.2, '2.0', '2x', '1e1', '+1', '2 3', -1, NaN, Infinity]) {
    assert.throws(() => normalizeQuantity(invalid), { code: 'INVALID_SERVICE_QUANTITY' });
  }
  assert.equal(normalizeQuantity('3'), 3);
  assert.throws(() => normalizeQuantity('0'), /Số lượng dịch vụ/);
  assert.throws(() => normalizeQuantity('21'), /Số lượng dịch vụ/);
});

test('paymentActionState only enables confirmed unpaid invoices', () => {
  for (const invoice of [null, { ma_thanh_toan: null }, { ma_thanh_toan: 'TT01', trang_thai_thanh_toan: null }]) {
    const state = paymentActionState(invoice && {
      trang_thai_dat: 'Da xac nhan', tong_tien: 200000, trang_thai_thanh_toan: 'Chua thanh toan', ...invoice,
    });
    assert.equal(state.canEditServices, false);
    assert.equal(state.canPay, false);
  }
  assert.equal(paymentActionState({
    totalsValid: true,
    ma_thanh_toan: 'TT01',
    trang_thai_dat: 'Da xac nhan',
    trang_thai_thanh_toan: 'Chua thanh toan',
    tong_tien: 200000,
  }).canPay, true);

  assert.equal(paymentActionState({
    ma_thanh_toan: 'TT01',
    trang_thai_dat: 'Cho xac nhan',
    trang_thai_thanh_toan: 'Chua thanh toan',
    tong_tien: 200000,
  }).canPay, false);

  assert.equal(paymentActionState({
    ma_thanh_toan: 'TT01',
    trang_thai_dat: 'Da xac nhan',
    trang_thai_thanh_toan: 'Da thanh toan',
    tong_tien: 200000,
  }).canEditServices, false);
});

test('inconsistent invoices require verification before payment', () => {
  const state = paymentActionState({
    ma_thanh_toan: 'TT01',
    trang_thai_dat: 'Da xac nhan',
    trang_thai_thanh_toan: 'Chua thanh toan',
    tong_tien: 200000,
    totalsValid: false,
  });
  assert.equal(state.canPay, false);
  assert.equal(state.canEditServices, false);
  assert.match(state.reason, /xác minh/);
});

test('serviceIcon provides useful catalog icons without image assets', () => {
  assert.equal(serviceIcon('Bong thue'), '⚽');
  assert.equal(serviceIcon('Nuoc suoi'), '🥤');
});

test('invoice API flags legacy combinations for review like the transaction page', async () => {
  const { presentInvoice } = require('../../src/services/paymentService');
  const { transactionState } = require('../../src/utils/transaction');
  for (const status of [null, 'Cho xac nhan', 'Da huy']) {
    const invoice = {
      ma_thanh_toan: 'TT1', trang_thai_dat: status, trang_thai_thanh_toan: 'Da thanh toan',
      tong_tien: 100, tong_tien_san: 100, tong_tien_dich_vu: 0, totalsValid: true,
    };
    const result = await presentInvoice({ invoice, services: [] }, []);
    assert.deepEqual(result.actionState, {
      canEditServices: false, canPay: false, reason: transactionState(invoice, invoice).description,
    });
  }
});
