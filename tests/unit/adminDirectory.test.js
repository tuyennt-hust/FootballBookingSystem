const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('../../src/services/adminService');
const repository = require('../../src/repositories/adminRepository');
const { validateAreaInput } = require('../../src/utils/admin');

const admin = { role: 'Admin', accountId: 'TK1' };

test('unexpected account states cannot be unlocked, including after the row was locked', async t => {
  const row = { ma_tai_khoan: 'TK2', vai_tro: 'Chu san', trang_thai: null };
  t.mock.method(repository, 'findAccounts', async () => ({ total: 1, rows: [row] }));
  const { accounts } = await service.getAccounts({}, admin);
  assert.equal(accounts[0].canChangeStatus, false);
  assert.equal(accounts[0].statusMeta.label, 'Cần kiểm tra');
  t.mock.method(repository, 'findAccountById', async () => row);
  t.mock.method(repository, 'updateAccountStatus', async (_, guard) => { guard(row); return row; });
  await assert.rejects(service.setAccountStatus('TK2', 'Hoat dong', admin), { status: 409 });
});

test('an older form cannot overwrite an intervening lock/unlock cycle', async t => {
  const row = { ma_tai_khoan: 'TK2', vai_tro: 'Chu san', trang_thai: 'Hoat dong' };
  t.mock.method(repository, 'findAccountById', async () => row);
  t.mock.method(repository, 'updateAccountStatus', async (_, guard) => {
    guard({ ...row, revision: '122' });
    return row;
  });
  await assert.rejects(service.setAccountStatus('TK2', 'Bi khoa', admin,
    { previous: 'Hoat dong', revision: '120' }), { code: 'ACCOUNT_CHANGED', status: 409 });
});

test('area input rejects overlong and structured values instead of silently renaming', () => {
  for (const name of ['x'.repeat(101), ['Sân 1', 'Sân 2']]) {
    assert.throws(() => validateAreaInput({ name, district: 'Quận 1' }), { code: 'INVALID_AREA_NAME' });
  }
});

test('new directory inspection endpoints require administrator privileges', async () => {
  for (const role of ['Chu san', 'Khach hang']) {
    await assert.rejects(service.getAccountDetail('TK1', { role }), { status: 403 });
    await assert.rejects(service.getArea('KV01', { role }), { status: 403 });
    await assert.rejects(service.getAreaPage({}, { role }), { status: 403 });
  }
});
