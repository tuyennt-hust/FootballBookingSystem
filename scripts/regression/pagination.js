const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const { DB_HOST, DB_NAME, DB_USER } = process.env;
assert.equal(DB_HOST, '127.0.0.1');
assert.match(DB_USER, /^fb_[0-9a-f]{24}$/);
assert.equal(DB_NAME, DB_USER + '_app');
assert(path.basename(process.cwd()).startsWith(DB_USER));
assert(!fs.existsSync('.env'));
const large = process.argv[2] === 'large';
const database = large ? DB_USER + '_big' : DB_NAME;
process.env.DB_NAME = database;

const db = require('../../src/config/database');
const admin = require('../../src/repositories/adminRepository');
const booking = require('../../src/repositories/bookingRepository');
const owner = require('../../src/repositories/ownerRepository');
const pitch = require('../../src/repositories/pitchRepository');
const pitchService = require('../../src/services/pitchService');

async function exercise() {
  const target = await db.query("SELECT current_database() AS db, current_user AS role, current_setting('cluster_name') AS cluster");
  assert.deepEqual(target.rows, [{ db: database, role: DB_USER, cluster: DB_USER }]);

  // Only compare slices of lists with unique ordering keys.
  const expected = await db.query('SELECT ma_san FROM san_bong ORDER BY ma_san');
  assert.equal(expected.rowCount, large ? 100 : 40);
  if (!large) {
    for (const [q, count] of Object.entries({
      'Bách Khoa': 5, 'BÁCH KHOA': 5, 'bach khoa': 0, 'BACH KHOA': 0,
      'Cầu Giấy': 4, 'cau giay': 0, 'Đống Đa': 5, 'dong da': 0,
    })) {
      const page = await pitchService.getPublicPitchList({ q });
      assert.equal(page.pagination.totalItems, count, q);
    }
    const area = await pitchService.getPublicPitchList({ area: 'KV03' });
    assert.deepEqual(area.pitches.map(p => p.ma_san), ['S03', 'S11', 'S19', 'S35']);
    for (const [sort, order] of Object.entries({
      name_asc: 'ten_san, ma_san',
      price_asc: 'gia_thue, ten_san, ma_san',
      price_desc: 'gia_thue DESC, ten_san, ma_san',
    })) {
      const all = await db.query("SELECT ma_san FROM san_bong WHERE trang_thai='Hoat dong' ORDER BY " + order);
      const actual = [];
      for (let page = 1; page <= 4; page++) {
        const result = await pitchService.getPublicPitchList({ sort, page: String(page) });
        actual.push(...result.pitches.map(p => p.ma_san));
      }
      assert.deepEqual(actual, all.rows.map(p => p.ma_san));
    }
  }
  const ids = [];
  for (let offset = 0; offset < expected.rowCount; offset += 12) {
    const page = await admin.findPitches({ limit: 12, offset });
    assert.equal(page.total, expected.rowCount);
    ids.push(...page.rows.map(row => row.ma_san));
  }
  assert.deepEqual(ids, expected.rows.map(row => row.ma_san));
  const empty = await admin.findPitches({ limit: 12, offset: 1000 });
  assert.deepEqual(empty, { rows: [], total: expected.rowCount });

  const account = await admin.findAccounts({ q: 'quản trị viên', role: 'Admin', limit: 12, offset: 0 });
  assert.equal(account.total, 1);
  assert.equal(account.rows[0].vai_tro, 'Admin');
  const invoices = await admin.findInvoices({ status: 'Da thanh toan', limit: 12, offset: 12 });
  assert.equal(invoices.total, large ? 3569 : 69);
  assert(invoices.rows.every(row => row.trang_thai_thanh_toan === 'Da thanh toan'));
  const pending = await admin.findBookings({
    q: '%', bookingStatus: 'Cho xac nhan', paymentStatus: 'Da thanh toan', limit: 12, offset: 0,
  });
  assert.deepEqual(pending, { rows: [], total: 0 });

  const { rows: [sample] } = await db.query(`
    SELECT ds.ma_san, ds.ma_khach_hang, sb.ma_chu_san, ds.ngay_dat::text AS day, ds.ma_khung_gio
    FROM dat_san ds JOIN san_bong sb USING (ma_san)
    WHERE ds.trang_thai_dat = 'Da xac nhan' AND sb.trang_thai = 'Hoat dong'
    ORDER BY ds.ma_dat_san LIMIT 1`);
  const options = { limit: 6000, offset: 0, status: 'Da xac nhan' };
  const customer = await booking.findCustomerBookings({ ...options, customerId: sample.ma_khach_hang });
  const scoped = await owner.findOwnerBookings({
    ...options, ownerId: sample.ma_chu_san, pitchId: sample.ma_san,
  });
  for (const page of [customer, scoped]) {
    assert(page.total > 0);
    assert.equal(page.total, page.rows.length);
    assert.equal(new Set(page.rows.map(row => row.ma_dat_san)).size, page.total);
    assert(page.rows.every(row => row.trang_thai_dat === options.status));
  }
  assert(customer.rows.every(row => row.ma_khach_hang === sample.ma_khach_hang));
  assert(scoped.rows.every(row => row.ma_san === sample.ma_san));
  const foreign = await owner.findOwnerBookings({ ...options, ownerId: 'NONE', pitchId: sample.ma_san });
  assert.deepEqual(foreign, { rows: [], total: 0 });
  if (large) {
    const ownerId = sample.ma_chu_san;
    const expected = await db.query(`
      SELECT ds.ma_dat_san
      FROM dat_san ds JOIN san_bong sb USING (ma_san) JOIN khung_gio kg USING (ma_khung_gio)
      WHERE sb.ma_chu_san = $1
      ORDER BY CASE WHEN ds.trang_thai_dat = 'Cho xac nhan' THEN 0 ELSE 1 END,
               ds.ngay_dat DESC, kg.gio_bat_dau DESC, ds.ma_dat_san DESC`, [ownerId]);
    for (let offset = 0; offset <= expected.rowCount; offset += 10) {
      const page = await owner.findOwnerBookings({ ownerId, limit: 10, offset });
      assert.equal(page.total, expected.rowCount);
      assert.deepEqual(page.rows.map(row => row.ma_dat_san),
        expected.rows.slice(offset, offset + 10).map(row => row.ma_dat_san));
    }
  }
  const slots = await pitch.findAvailability(sample.ma_san, sample.day);
  assert.equal(slots.find(slot => slot.ma_khung_gio === sample.ma_khung_gio).con_trong, false);

  const last = await pitchService.getPublicPitchList({ page: '9999', q: '_', sort: 'price_desc' });
  assert.equal(last.pagination.page, last.pagination.totalPages);
  assert.equal(last.pagination.totalItems, large ? 100 : 33);
  assert.equal(last.pitches.length, last.pagination.totalItems % 9);
  console.log('PASS repository pagination, scopes, search and availability', large ? 'large' : 'demo');
}

exercise().catch(error => {
  console.error('FAIL repository pagination', error.code, error.stack.split('\n').find(line => line.includes('pagination.js')));
  process.exitCode = 1;
}).finally(() => db.close());
