const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { DB_HOST, DB_NAME, DB_USER } = process.env;
assert.equal(DB_HOST, '127.0.0.1');
assert.match(DB_USER, /^fb_[0-9a-f]{24}$/);
assert.equal(DB_NAME, DB_USER + '_app');
assert(path.basename(process.cwd()).startsWith(DB_USER));
assert(!fs.existsSync('.env'));
const db = require('../../src/config/database');
const admin = require('../../src/repositories/adminRepository');
const owner = require('../../src/repositories/ownerRepository');
const customer = require('../../src/repositories/customerRepository');
const { getFinancialSummary } = require('../../src/repositories/reporting');

const period = { ownerId: null, from: '2000-01-01', until: '2100-01-01' };

async function checkFixtures() {
  const all = await getFinancialSummary(period);
  assert.equal(all.paid_revenue, '47794000.00');
  assert.equal(all.exceptions, 0);
  assert.equal(all.cancelled_count, 18);
  assert.equal(all.cancelled_unknown_pitch_count, 18);
  assert.equal(all.cancelled_known_pitch_value, null);
  assert.equal(all.undated_paid, 69);
  assert.equal(all.undated_value, all.paid_revenue);
  assert.equal(all.dated_paid, 0);
  assert.equal(Number(all.payments_in_period), 0);
  const dashboard = await admin.getDashboard();
  assert.equal(dashboard.stats.paid_revenue, all.paid_revenue);
  assert.equal(dashboard.stats.unpaid_count, 23);
  assert.equal(dashboard.stats.paid_count, 69);
  assert.equal(dashboard.stats.undated_count, 69);
  assert.equal(dashboard.stats.cancelled_count, 18);
  assert.equal(dashboard.stats.tong_don, 120);
  assert.deepEqual(dashboard.stats.review, []);
  const { rows } = await db.query(`
    SELECT COUNT(*) AS total FROM v_doi_soat_hoa_don
    WHERE financial_state = 'not_required' AND trang_thai_thanh_toan = 'Chua thanh toan'`);
  assert.equal(rows[0].total, '18');
  const stats = await admin.getStatistics();
  assert.deepEqual(dashboard.stats.revenue_areas, stats.areas.slice(0, 5).map(area => ({
    areaId: area.ma_khu_vuc, name: area.ten_khu_vuc, revenue: area.tong_doanh_thu,
  })));
  assert(stats.topCustomers.every(row => !('sdt' in row)));
  assert(dashboard.recentBookings.every(row => !('sdt' in row)));
  const { invoiceStatus } = require('../../src/utils/transaction');
  const first = await admin.findBookings({ limit: 60, offset: 0 });
  const second = await admin.findBookings({ limit: 60, offset: 60 });
  const allRows = [...first.rows, ...second.rows];
  assert.equal(first.total, 120);
  assert.equal(second.total, 120);
  assert.equal(new Set(allRows.map(row => row.ma_dat_san)).size, 120);
  const invoices = await admin.findInvoices({ limit: 120, offset: 0 });
  for (const rows of [allRows, invoices.rows]) {
    const labels = rows.map(row => invoiceStatus(row).label);
    assert.equal(labels.filter(label => label === 'Không cần thanh toán').length, 18);
    assert.equal(labels.filter(label => label === 'Chưa thể thanh toán').length, 10);
    assert.equal(labels.filter(label => label === 'Chưa thanh toán').length, 23);
  }
  const customerTotals = await db.query('SELECT ma_khach_hang, tong_chi_tieu FROM fn_phan_loai_khach_hang()');
  for (const row of customerTotals.rows) {
    assert.equal((await customer.getSummary(row.ma_khach_hang)).tong_da_chi, row.tong_chi_tieu);
  }
  for (const { ma_chu_san: ownerId } of (await db.query('SELECT ma_chu_san FROM chu_san')).rows) {
    const scoped = await getFinancialSummary({ ...period, ownerId });
    assert.equal((await owner.getDashboard(ownerId)).stats.paid_revenue, scoped.paid_revenue);
  }
  console.log('PASS finance management scope, unpaid, cancelled, legacy undated and contact projections');
}

async function anomalies(client) {
  const { rows } = await client.query(`
    SELECT ma_dat_san FROM v_doi_soat_hoa_don
    WHERE financial_state='paid' ORDER BY ma_dat_san LIMIT 4`);
  const ids = rows.map(row => row.ma_dat_san);
  await client.query('DELETE FROM thanh_toan WHERE ma_dat_san=$1', [ids[0]]);
  await client.query('UPDATE thanh_toan SET tong_tien=NULL WHERE ma_dat_san=$1', [ids[1]]);
  await client.query('UPDATE thanh_toan SET trang_thai_thanh_toan=NULL WHERE ma_dat_san=$1', [ids[2]]);
  await client.query('UPDATE thanh_toan SET tong_tien=tong_tien+0.01 WHERE ma_dat_san=$1', [ids[3]]);
  await client.query("UPDATE thanh_toan SET trang_thai_thanh_toan='Da thanh toan' WHERE ma_dat_san='DS003'");
  // Keep the real count and page queries inside this test's rollback-only snapshot.
  const query = db.query;
  try {
    db.query = client.query.bind(client);
    const result = await admin.findBookings({ q: ids[0], limit: 12, offset: 0 });
    assert.equal(result.total, 1);
    assert.equal(result.rows[0].ma_thanh_toan, null);
    assert.equal(require('../../src/utils/transaction').invoiceStatus(result.rows[0]).label, 'Chưa có hóa đơn');
  } finally {
    db.query = query;
  }
  const items = await client.query(`
    SELECT financial_state FROM v_lich_dat_san_chi_tiet
    WHERE ma_dat_san=ANY($1) ORDER BY ma_dat_san`, [ids]);
  assert.deepEqual(items.rows.map(row => row.financial_state),
    ['missing_invoice', 'invalid_total', 'unknown_payment', 'invalid_total']);
  const summary = await getFinancialSummary(period, client);
  assert.equal(summary.exceptions, 5);
  assert.equal(summary.cancelled_count, 17);
  assert.equal(summary.all_paid, 65);
  const { rows: [check] } = await client.query(`
    SELECT (SELECT COUNT(*) FROM v_lich_dat_san_chi_tiet) AS bookings,
           (SELECT COUNT(*) FROM v_chi_tiet_hoa_don) AS invoices,
           (SELECT SUM(tt.tong_tien) FROM thanh_toan tt
             WHERE trang_thai_thanh_toan='Da thanh toan'
             AND ma_dat_san <> ALL($1)) AS expected,
           (SELECT SUM(tong_doanh_thu) FROM v_doanh_thu_theo_thang) AS monthly,
           (SELECT SUM(tong_doanh_thu) FROM v_doanh_thu_theo_khu_vuc) AS areas,
           (SELECT SUM(tong_chi_tieu) FROM fn_phan_loai_khach_hang()) AS customers`,
  [[...ids, 'DS003']]);
  assert.equal(check.bookings, '120');
  assert.equal(check.invoices, '119');
  for (const value of [check.expected, check.monthly, check.areas, check.customers]) {
    assert.equal(value, summary.paid_revenue);
  }
  console.log('PASS finance missing, null, invalid, ineligible paid and reporting parity');
}

async function boundaries(client) {
  // Synthetic timestamps live only in the temporary report input, never on business records.
  await client.query(`
    CREATE TEMP TABLE v_doi_soat_hoa_don ON COMMIT DROP AS
    SELECT 'S01'::text AS ma_san, 'paid'::text AS financial_state, v.tong_tien AS tien_san, v.*
    FROM (VALUES
      ('2026-06-30'::date, '2026-06-30 16:59:59.999999+00'::timestamptz, 0.01),
      ('2026-06-30', '2026-06-30 17:00:00+00', 0.48),
      ('2026-07-01', '2026-07-01 17:00:00+00', 1.01),
      ('2026-07-01', NULL, 2.50)
    ) v(ngay_dat, thoi_diem_thanh_toan, tong_tien)`);
  for (const zone of ['UTC', 'Asia/Ho_Chi_Minh', 'America/Los_Angeles']) {
    await client.query("SELECT set_config('TimeZone', $1, true)", [zone]);
    const record = await getFinancialSummary({ ...period, from: '2026-07-01', until: '2026-07-02' }, client);
    assert.equal(record.paid_revenue, '3.51');
    assert.equal(record.payments_in_period, '0.48');
    assert.equal(record.undated_paid, 1);
    assert.equal(record.dated_paid, 3);
  }
  console.log('PASS finance distinct playing and payment dates, decimal totals, local midnight and month boundary');
}

async function run() {
  const { rows } = await db.query("SELECT current_database() AS db, current_user AS role, current_setting('cluster_name') AS cluster");
  assert.deepEqual(rows, [{ db: DB_NAME, role: DB_USER, cluster: DB_USER }]);
  await checkFixtures();
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await anomalies(client);
    await boundaries(client);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

run().catch(error => {
  console.error('FAIL finance', error.code, error.stack.split('\n').find(line => line.includes('finance.js')));
  process.exitCode = 1;
}).finally(() => db.close());
