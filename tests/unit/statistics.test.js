const { test } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../../src/config/database');
const repository = require('../../src/repositories/adminRepository');
const service = require('../../src/services/adminService');
const formatMoney = require('../../src/utils/formatMoney');
const ejs = require('ejs');

function snapshot() {
  return {
    topCustomers: [], customerSegments: [], monthly: [], areas: [], pitches: [], services: [],
    total: 0, confirmed: 0, pending: 0, cancelled: 0,
  };
}

test('one admin statistics snapshot keeps undefined cancellation rate internal', async t => {
  const query = t.mock.method(db, 'query', async () => ({ rows: [snapshot()] }));
  const report = await repository.getStatistics();
  assert.equal(query.mock.callCount(), 1);
  assert.deepEqual(report.cancellation, { tong_so_don: 0, so_don_huy: 0, ty_le_huy_phan_tram: null });
  const api = await service.getStatistics({ role: 'Admin' });
  assert.deepEqual(api.cancellation, { total: 0, cancelled: 0, rate: 0 });
  assert.deepEqual(api.segmentCounts, { VIP: 0, 'Than thiet': 0, 'Tiem nang': 0 });
  const html = await ejs.renderFile('views/admin/statistics.ejs', { ...api, formatMoney });
  assert.match(html, /Chưa có đơn/);
});

test('statistics retains decimal precision from pg through the service and rendered table', async t => {
  const row = snapshot();
  const large = '9007199254740993.01';
  row.monthly.push({
    thang: '2024-02-01', so_luot_dat: '12345678', doanh_thu_tien_san: large,
    doanh_thu_dich_vu: '0.00', tong_doanh_thu: large,
  });
  row.services.push({ ten_dv: 'Nước', doanh_thu_dich_vu: '0.01', don_gia: '12000.00' });
  Object.assign(row, { total: 120, cancelled: 18, confirmed: 92, pending: 10 });
  t.mock.method(db, 'query', async () => ({ rows: [row] }));
  const api = await service.getStatistics({ role: 'Admin' });
  assert.equal(api.monthly[0].thang, '2024-02-01');
  assert.equal(api.monthly[0].tong_doanh_thu, large);
  assert.equal(api.monthly[0].doanh_thu_dich_vu, 0);
  assert.equal(api.services[0].doanh_thu_dich_vu, 0.01);
  assert.equal(api.services[0].don_gia, '12000.00');
  assert.equal(api.cancellation.rate, 15);
  const html = await ejs.renderFile('views/admin/statistics.ejs', { ...api, formatMoney });
  assert.ok(html.includes('9.007.199.254.740.993,01'));
  assert.ok(html.includes('0,01'));
});

test('statistics rejects non-admin sessions before the database read', async t => {
  const query = t.mock.method(db, 'query', async () => ({ rows: [snapshot()] }));
  for (const role of ['Chu san', 'Khach hang', null]) {
    await assert.rejects(service.getStatistics(role && { role }), { status: 403 });
  }
  assert.equal(query.mock.callCount(), 0);
});
