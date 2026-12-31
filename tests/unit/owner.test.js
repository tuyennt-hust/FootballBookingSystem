const test = require('node:test');
const assert = require('node:assert/strict');
const { requireOwner, validatePitchInput } = require('../../src/utils/owner');
const { getPitchImage, pitchStatusMeta } = require('../../src/utils/pitch');


test('requireOwner accepts a valid owner session', () => {
  const user = { role: 'Chu san', ownerId: 'CS01' };
  assert.equal(requireOwner(user), user);
});

test('owner detail keeps stored pending and uses the database clock for action and label', async t => {
  const service = require('../../src/services/ownerService');
  const repository = require('../../src/repositories/ownerRepository');
  const user = { role: 'Chu san', ownerId: 'CS01' };
  const row = {
    ma_dat_san: 'DS001', trang_thai_dat: 'Cho xac nhan',
    ngay_dat: '2026-01-01', bat_dau_luc: '2000-01-01T00:00:00Z',
  };
  t.mock.method(repository, 'findOwnerBookingById', async () => row);
  for (const [state, label] of [
    ['pending', 'Chờ xác nhận'], ['started', 'Đã qua giờ bắt đầu'],
    ['ended', 'Ca đã kết thúc'], ['unknown', 'Cần kiểm tra'],
  ]) {
    row.operational_state = state;
    const result = await service.getBookingDetail('DS001', user);
    assert.equal(result.trang_thai_dat, 'Cho xac nhan');
    assert.equal(result.canConfirm, state === 'pending');
    assert.equal(result.bookingStatus.label, label);
  }
});

test('requireOwner rejects a customer session', () => {
  assert.throws(
    () => requireOwner({ role: 'Khach hang', customerId: 'KH01' }),
    /Chỉ tài khoản chủ sân/,
  );
});

test('validatePitchInput normalizes a valid payload', () => {
  const result = validatePitchInput({
    name: '  Sân Demo  ',
    address: '  Số 1 Đại Cồ Việt  ',
    pitchType: 'San 7 nguoi',
    areaId: 'kv01',
    price: '350000',
  });

  assert.deepEqual(result, {
    name: 'Sân Demo',
    address: 'Số 1 Đại Cồ Việt',
    pitchType: 'San 7 nguoi',
    areaId: 'KV01',
    price: 350000,
  });
});

test('pitch prices preserve two decimal places through the existing upper limit', () => {
  const validate = price => validatePitchInput({
    name: 'Sân Demo', address: 'Địa chỉ hợp lệ', pitchType: 'San 5 nguoi', areaId: 'KV01', price,
  });
  for (const price of ['0.01', 0.4, '1.25', 200001, '10000000']) assert.equal(validate(price).price, Number(price));
  for (const price of [0, 0.001, '1.251', '1e2', 10000001, true, [1]]) {
    assert.throws(() => validate(price), { code: 'INVALID_PRICE' });
  }
});

test('VND labels preserve stored fractions without adding zeros to whole amounts', () => {
  const formatMoney = require('../../src/utils/formatMoney');
  assert.match(formatMoney('0.01'), /^0,01/);
  assert.match(formatMoney('240000.00'), /^240\.000\s/);
});

test('validatePitchInput rejects invalid price', () => {
  assert.throws(
    () => validatePitchInput({
      name: 'Sân Demo',
      address: 'Địa chỉ hợp lệ',
      pitchType: 'San 5 nguoi',
      areaId: 'KV01',
      price: '-1',
    }),
    /Giá thuê/,
  );
});

test('getPitchImage prefers uploaded image and falls back by type', () => {
  assert.equal(getPitchImage('San 5 nguoi', '/uploads/pitches/a.webp'), '/uploads/pitches/a.webp');
  assert.equal(getPitchImage('San 5 nguoi', null), '/images/pitch-5.svg');
});

test('pitchStatusMeta maps maintenance status', () => {
  assert.equal(pitchStatusMeta('Bao tri').label, 'Bảo trì');
});

test('validatePitchInput accepts round price 200000', () => {
  const result = validatePitchInput({
    name: 'Sân Bách Khoa',
    address: 'Lê Thanh Nghị, Hai Bà Trưng',
    pitchType: 'San 7 nguoi',
    areaId: 'KV01',
    price: '200000',
  });
  assert.equal(result.price, 200000);
});
