// Run only through run.js. The reports database is rebuilt for every regression run.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { DB_HOST, DB_NAME, DB_USER } = process.env;
assert.equal(DB_HOST, '127.0.0.1');
assert.match(DB_USER, /^fb_[0-9a-f]{24}$/);
assert.equal(DB_NAME, DB_USER + '_app');
assert(path.basename(process.cwd()).startsWith(DB_USER));
assert(!fs.existsSync('.env'));
assert(['demo', 'large'].includes(process.argv[2]));
const large = process.argv[2] === 'large';
const database = DB_USER + (large ? '_big' : '_reports');
process.env.DB_NAME = database;

const db = require('../../src/config/database');
const { getReport } = require('../../src/services/analyticsService');
const manager = { role: 'Admin' };
const admin = require('../../src/repositories/adminRepository');
const service = require('../../src/services/adminService');
const { getFinancialSummary } = require('../../src/repositories/reporting');
const period = { from: '2000-01-01', until: '2100-01-01', ownerId: null };

async function rows(sql, args) {
  return (await db.query(sql, args)).rows;
}

// Independent oracle from the legacy schema. Use the customer classification
// function before LIMIT to resolve ties the old top-ten function could drop.
// Only the rank, order of tied IDs, segment order and empty ratio are amended.
async function compare(scenario) {
  const expected = {
    topCustomers: await rows(`
      SELECT dense_rank() OVER (ORDER BY tong_chi_tieu DESC) AS xep_hang,
             ma_khach_hang, ho_va_ten, tong_chi_tieu
        FROM fn_phan_loai_khach_hang() WHERE tong_chi_tieu > 0
        ORDER BY tong_chi_tieu DESC, ma_khach_hang LIMIT 10`),
    customerSegments: await rows(`
      SELECT phan_loai, COUNT(*)::integer AS customers FROM fn_phan_loai_khach_hang()
      GROUP BY phan_loai ORDER BY phan_loai`),
    monthly: await rows('SELECT * FROM v_doanh_thu_theo_thang ORDER BY thang DESC LIMIT 12'),
    areas: await rows('SELECT * FROM v_doanh_thu_theo_khu_vuc ORDER BY tong_doanh_thu DESC NULLS LAST, ma_khu_vuc LIMIT 10'),
    pitches: await rows('SELECT * FROM v_doanh_thu_theo_san ORDER BY tong_doanh_thu DESC NULLS LAST, ma_san LIMIT 10'),
    services: await rows('SELECT * FROM v_dich_vu_ban_chay ORDER BY doanh_thu_dich_vu DESC NULLS LAST, ma_dich_vu LIMIT 10'),
    cancellation: (await rows(`
      SELECT count(*)::int AS tong_so_don,
        count(*) FILTER (WHERE trang_thai_dat='Da huy')::int AS so_don_huy,
        round(100.0 * count(*) FILTER (WHERE trang_thai_dat='Da huy') / nullif(count(*),0),2)
          AS ty_le_huy_phan_tram FROM dat_san`))[0],
  };
  const report = await admin.getStatistics();
  assert.deepStrictEqual(report, expected, scenario);
  const legacy = await rows('SELECT tong_chi_tieu FROM fn_top_10_khach_hang_chi_tieu() ORDER BY tong_chi_tieu DESC');
  assert.deepEqual(report.topCustomers.map(r => r.tong_chi_tieu), legacy.map(r => r.tong_chi_tieu));
  console.log('PASS seven reporting groups', scenario);
  return report;
}

async function concentrate() {
  const original = db.query;
  try {
    await db.withTransaction(async client => {
      db.query = client.query.bind(client);
      await client.query('SAVEPOINT original_owners');
      await rows("UPDATE san_bong SET ma_chu_san='CS01'");
      const other = await getFinancialSummary({ ...period, ownerId: 'CS02' }, client);
      assert.equal(other.all_paid, 0);
      assert.equal(other.unpaid_count, 0);
      const only = await getFinancialSummary({ ...period, ownerId: 'CS01' }, client);
      assert.equal(only.paid_revenue, '1535196000.00');
      await compare('large, all pitches under one owner');
      await client.query('ROLLBACK TO SAVEPOINT original_owners');
    });
  } finally {
    db.query = original;
  }
}

async function anomalies() {
  const ids = (await rows("SELECT ma_dat_san FROM v_doi_soat_hoa_don WHERE financial_state='paid' ORDER BY 1 LIMIT 4"))
    .map(row => row.ma_dat_san);
  await rows('DELETE FROM thanh_toan WHERE ma_dat_san=$1', [ids[0]]);
  await rows('UPDATE thanh_toan SET tong_tien=NULL WHERE ma_dat_san=$1', [ids[1]]);
  await rows('UPDATE thanh_toan SET trang_thai_thanh_toan=NULL WHERE ma_dat_san=$1', [ids[2]]);
  await rows('UPDATE thanh_toan SET tong_tien=tong_tien+0.01 WHERE ma_dat_san=$1', [ids[3]]);
  await rows("UPDATE thanh_toan SET trang_thai_thanh_toan='Da thanh toan' WHERE ma_dat_san='DS003'");
  const summary = await getFinancialSummary(period);
  assert.equal(summary.exceptions, 5);
  assert.equal(summary.all_paid, 65);
  await compare('missing, NULL, unknown, inaccurate and ineligible');
}

async function ranking() {
  await rows('TRUNCATE dat_san CASCADE');
  const empty = await compare('no bookings or service lines');
  assert.equal(empty.cancellation.ty_le_huy_phan_tram, null);
  assert.equal((await service.getStatistics({ role: 'Admin' })).cancellation.rate, 0);
  assert.equal(empty.topCustomers.length, 0);
  assert.deepEqual(empty.customerSegments, [{ phan_loai: 'Tiem nang', customers: 25 }]);
  assert.equal((await getFinancialSummary({ ...period, ownerId: 'CS01' })).all_paid, 0);

  // Distinct playing dates across the year boundary, one paid slot per customer.
  await rows(`INSERT INTO dat_san (ma_dat_san, ngay_dat, ma_san, ma_khach_hang, ma_khung_gio)
    SELECT 'RANK'||i, DATE '2025-12-25'+i, 'S01', 'KH'||lpad(i::text,2,'0'), 'KG01'
    FROM generate_series(1,11) AS g(i)`);
  const pending = await compare('pending only');
  const boundary = await getReport(manager, { from:'2025-12-31', to:'2026-01-01' });
  assert.equal(boundary.total, 2);
  assert.equal(boundary.cancellation.rate, 0);
  assert.equal((await getReport(manager, { from:'2024-02-29', to:'2024-02-29' })).cancellation.rate, null);
  assert.equal(pending.cancellation.ty_le_huy_phan_tram, '0.00');
  await rows("UPDATE dat_san SET trang_thai_dat='Da xac nhan'");
  const unpaid = await compare('no paid invoices');
  assert.equal(unpaid.monthly.length, 0);
  assert.equal((await getFinancialSummary(period)).unpaid_count, 11);
  await rows("UPDATE thanh_toan SET trang_thai_thanh_toan='Da thanh toan'");
  const ranked = await compare('equal customer spending across tenth place');
  assert.equal(ranked.monthly.length, 2);
  assert.deepEqual(ranked.topCustomers.map(r => r.xep_hang), Array(10).fill('1'));
  assert.deepEqual(ranked.topCustomers.map(r => r.ma_khach_hang),
    Array.from({ length: 10 }, (_, i) => 'KH' + String(i+1).padStart(2, '0')));
  assert.deepEqual(await admin.getStatistics(), ranked);
  await rows('TRUNCATE dat_san CASCADE');
}

async function concurrentWrites() {
  const future = "(clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date";
  const book = id => `SELECT fn_dat_san_bong('${id}','KH01','S01','KG06',${future}+45)`;
  const cancel = "SELECT fn_huy_don_dat_san('CANCEL')";
  const confirm = "SELECT fn_xac_nhan_don_dat_san('PAID')";
  const firstPrice = "SELECT fn_them_dich_vu_cho_don('PAID','DV01',20)";
  const nextPrice = "SELECT fn_them_dich_vu_cho_don('PAID','DV01',1)";
  const pay = "SELECT fn_thanh_toan_hoa_don('PAID')";
  const lock = "UPDATE tai_khoan SET trang_thai='Bi khoa' WHERE ma_tai_khoan=(SELECT ma_tai_khoan FROM chu_san WHERE ma_chu_san='CS01')";

  // The producer stops after each write, before commit. A separate pooled
  // connection must still read exactly the previous seven groups.
  async function transition(statement, verify) {
    const before = await admin.getStatistics();
    await db.withTransaction(async writer => {
      await writer.query(statement);
      assert.deepEqual(await admin.getStatistics(), before);
    });
    await verify();
  }
  await transition(book('CANCEL'), async () => {
    assert.equal((await admin.getStatistics()).cancellation.tong_so_don, 1);
  });
  await transition(cancel, async () => {
    const allCancelled = await compare('cancelled only');
    assert.equal(allCancelled.cancellation.ty_le_huy_phan_tram, '100.00');
    assert.equal((await getFinancialSummary(period)).unpaid_count, 0);
  });
  await transition(book('PAID'), async () => {
    assert.equal((await admin.getStatistics()).cancellation.ty_le_huy_phan_tram, '50.00');
  });
  const assertDebt = async amount => {
    assert.equal((await getFinancialSummary(period)).outstanding, amount);
    assert.equal((await admin.getStatistics()).services.length, 0);
  };
  await transition(confirm, () => assertDebt('240000.00'));
  await transition(firstPrice, () => assertDebt('440000.00'));
  await rows("UPDATE dich_vu SET don_gia=12000 WHERE ma_dich_vu='DV01'");
  await transition(nextPrice, () => assertDebt('452000.00'));

  await assert.rejects(db.withTransaction(async writer => {
    await writer.query(pay);
    await assertDebt('452000.00');
    await writer.query('SELECT 1/0');
  }), { code: '22012' });
  await assertDebt('452000.00');

  // Hold an actual report transaction across the payment commit. Ordinary
  // reporting must not prevent the writer from acquiring its row locks.
  const query = db.query;
  const reader = await db.pool.connect();
  try {
    await reader.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    db.query = reader.query.bind(reader);
    const before = await admin.getStatistics();
    await db.withTransaction(async writer => {
      await writer.query("SET LOCAL lock_timeout='3s'");
      await writer.query(pay);
    });
    assert.deepEqual(await admin.getStatistics(), before);
  } finally {
    db.query = query;
    await reader.query('ROLLBACK');
    reader.release();
  }
  const paid = await compare('payment with two historical prices');
  const [event] = await rows(`SELECT (thoi_diem_thanh_toan AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS day
    FROM v_doi_soat_hoa_don WHERE financial_state='paid'`);
  const collected = await getReport(manager, { basis:'paid', from:event.day, to:event.day, detail:'paid' });
  assert.equal(collected.undated, 0);
  assert.equal(collected.income, '452000.00');
  assert.equal(collected.extras, '212000.00');
  assert.equal(collected.records[0].paid_day, event.day);
  assert.equal(paid.services.length, 1);
  assert.equal(paid.services[0].so_don_su_dung, '1');
  assert.equal(paid.services[0].tong_so_luong_ban, '21');
  assert.equal(paid.services[0].doanh_thu_dich_vu, '212000.00');
  for (const group of [paid.monthly, paid.pitches, paid.areas]) {
    assert.equal(group.length, 1);
    assert.equal(group[0].tong_doanh_thu, '452000.00');
    assert.equal(group[0].so_luot_dat, '1');
  }
  assert.equal(paid.topCustomers[0].tong_chi_tieu, '452000.00');
  await transition(lock, async () => {
    assert.deepEqual(await admin.getStatistics(), paid);
    const [{ state }] = await rows("SELECT trang_thai AS state FROM tai_khoan JOIN chu_san USING(ma_tai_khoan) WHERE ma_chu_san='CS01'");
    assert.equal(state, 'Bi khoa');
  });
  assert.equal(db.pool.waitingCount, 0);
  assert.equal(db.pool.idleCount, db.pool.totalCount);
  console.log('PASS reports during creation, cancellation, confirmation, services, payment, rollback and locking');
}

async function analytics() {
  const june = { from: '2026-06-01', to: '2026-06-30' };
  const report = await getReport(manager, { ...june, detail: 'cancelled' });
  assert.equal(report.income, '47794000.00');
  assert.deepEqual(report.cancellation, { total: 120, cancelled: 18, rate: 15 });
  assert.equal(report.unpaid, 23);
  assert.equal(report.undated, 69);
  const more = await getReport(manager, { ...june, detail: 'cancelled', page: '2' });
  assert.deepEqual(report.cancellation, more.cancellation);
  const ids = [...report.records, ...more.records].map(r => r.ma_dat_san);
  assert.deepEqual(ids.sort(), (await rows("SELECT ma_dat_san FROM dat_san WHERE trang_thai_dat='Da huy'")).map(r => r.ma_dat_san).sort());
  const cash = await getReport(manager, { ...june, basis: 'paid' });
  assert.equal(cash.total, 0);
  assert.equal(cash.undated, 69);
  assert.equal(cash.income, null);
  const owner = { role: 'Chu san', ownerId: 'CS01' };
  const dashboard = await getReport(owner, { ...june, detail: 'all' });
  const allowed = await rows("SELECT ma_san FROM san_bong WHERE ma_chu_san='CS01'");
  const pitches = allowed.map(p => p.ma_san);
  assert.deepEqual(dashboard.options.map(p => p.ma_san).sort(), pitches.sort());
  assert.ok(dashboard.records.every(r => pitches.includes(r.ma_san)));
  const keys = dashboard.demand.map(r => [r.starts, r.ends, r.ma_khung_gio].join('/'));
  assert.deepEqual(keys, keys.slice().sort());
  assert.equal((await getReport(owner, { basis: 'paid' })).undated, dashboard.paid);
  assert.equal(dashboard.demand.reduce((n,r) => n+r.bookings,0), dashboard.total);
  assert.equal(dashboard.topCustomers.length + dashboard.customerSegments.length, 0);
  assert.equal(dashboard.income, (await getFinancialSummary({ ...period, ownerId: owner.ownerId })).paid_revenue);
  const foreign = report.options.find(p => !pitches.includes(p.ma_san));
  await assert.rejects(getReport(owner, { pitch: foreign.ma_san }), { status: 404 });
  const single = await getReport(owner, { pitch: pitches[0], detail:'all' });
  assert.ok(single.records.every(r => r.ma_san === pitches[0]));
  const untilJune = await getReport(owner, { pitch: pitches[0], to:'2026-06-30', basis:'paid' });
  assert.equal(untilJune.undated, single.paid);
  assert.equal((await getReport(manager, { from:'2026-07-01' })).total, 0);
  assert.equal((await getReport(manager, { to:'2026-06-30' })).total, report.total);
  assert.equal(single.total, (await rows('SELECT COUNT(*)::int AS n FROM dat_san WHERE ma_san=$1',[pitches[0]]))[0].n);
  console.log('PASS analytics scope, drill-down, historical dates and owner isolation');
}

async function run() {
  const guard = await rows("SELECT current_database() AS db, current_user AS role, current_setting('cluster_name') AS cluster");
  assert.deepEqual(guard, [{ db: database, role: DB_USER, cluster: DB_USER }]);
  const baseline = await compare(large ? '5120 bookings' : '120 bookings');
  assert.equal(baseline.cancellation.tong_so_don, large ? 5120 : 120);
  const summary = await getFinancialSummary(period);
  assert.equal(summary.paid_revenue, large ? '1535196000.00' : '47794000.00');
  if (large) {
    const cash = await getReport(manager, { basis:'paid' });
    const [ref] = await rows(`SELECT count(*)::int AS n FROM v_doi_soat_hoa_don
      WHERE financial_state='paid' AND thoi_diem_thanh_toan IS NULL`);
    assert.equal(cash.undated, ref.n);
    console.log('PASS large payment coverage', cash.undated);
    return concentrate();
  }
  assert.equal(baseline.cancellation.ty_le_huy_phan_tram, '15.00');
  await analytics();
  await anomalies();
  await ranking();
  await concurrentWrites();
}

run().catch(error => {
  console.error('FAIL reporting', error.code, error.stack.split('\n').find(line => line.includes('reporting.js')));
  process.exitCode = 1;
}).finally(() => db.close());
