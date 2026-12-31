const test = require('node:test');
const assert = require('node:assert/strict');
const { mapInvoice, mapBooking } = require('../../src/services/adminService')._private;
const formatMoney = require('../../src/utils/formatMoney');

const cancelled = {
  ma_thanh_toan: 'TT0001', trang_thai_dat: 'Da huy', ngay_dat: '2026-06-18',
  trang_thai_thanh_toan: 'Chua thanh toan', financial_state: 'not_required',
  tong_tien_san: '0.00', tong_tien_dich_vu: '0.00', tong_tien: '0.00',
};

test('admin preserves missing and malformed totals separately from genuine zero', () => {
  for (const value of [undefined, null, 'NaN', NaN, '', 'Infinity', false, '0x0']) {
    const item = mapBooking({ ...cancelled, tong_tien: value, financial_state: 'invalid_total' });
    assert.equal(item.tong_tien, null);
    assert.equal(item.paymentStatus.label, 'Cần kiểm tra');
    assert.equal(formatMoney(value), 'Cần kiểm tra');
  }
  assert.equal(mapInvoice(cancelled).tong_tien, 0);
  assert.equal(mapInvoice(cancelled).paymentStatus.label, 'Không cần thanh toán');
  assert.equal(mapInvoice(cancelled).trang_thai_thanh_toan, 'Chua thanh toan');
  assert.equal(mapInvoice({ ...cancelled, tong_tien: '0.48' }).tong_tien, 0.48);
});
