const test = require('node:test');
const assert = require('node:assert/strict');
const groupServices = require('../../src/utils/serviceGroups');

test('service groups retain recorded rates and cumulative quantities across catalog changes', () => {
  const lines = [10000, 12000].map((price, i) => ({
    ma_dich_vu: 'DV1', ten_dv: 'Nước', don_gia: price,
    so_luong: i ? 1 : 20, thanh_tien: i ? 12000 : 200000,
  }));
  const [group] = groupServices(lines);
  assert.deepEqual(group, { id: 'DV1', name: 'Nước', quantity: 21, amount: 212000, lines });
});

test('groups use identity even for identical names and sum in hundredths', () => {
  const row = { ma_dich_vu: 'A', ten_dv: 'Nước', so_luong: 1, don_gia: 0.1, thanh_tien: 0.1 };
  const groups = groupServices([row, { ...row, ma_dich_vu: 'B' }, { ...row, don_gia: 0.2, thanh_tien: 0.2 }]);
  assert.deepEqual(groups.map(g => g.amount), [0.3, 0.1]);
  assert.deepEqual(groupServices([]), []);
});
