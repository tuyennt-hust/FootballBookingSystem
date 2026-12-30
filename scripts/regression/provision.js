const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');

const { DB_HOST, DB_USER, DB_NAME } = process.env;
assert.equal(DB_HOST, '127.0.0.1');
assert.match(DB_USER, /^fb_[0-9a-f]{24}$/);
assert.equal(DB_NAME, DB_USER + '_app');
assert(path.basename(process.cwd()).startsWith(DB_USER));
assert(!fs.existsSync('.env'));
process.env.DB_NAME = DB_USER + '_fresh';
process.env.NODE_ENV = 'production';
const db = require('../../src/config/database');
const auth = require('../../src/services/authService');
const password = randomBytes(24).toString('hex');
const admin = 'operator_' + randomBytes(6).toString('hex');

function provision(mode, lines, expected, env = process.env) {
  const result = spawnSync(process.execPath, ['scripts/provision.js', mode, process.env.DB_NAME], {
    input: lines.join('\n') + '\n', encoding: 'utf8', env, timeout: 30000,
  });
  const output = result.stdout + result.stderr;
  assert(!output.includes(password) && !output.includes(admin) && !/\$2[aby]\$/.test(output));
  assert.equal(result.status, expected, mode + ' unexpected exit');
  return output;
}

function checkStartup() {
  // A new process loads the app and its session store each time.
  const child = spawnSync(process.execPath, ['scripts/regression/provision.js', 'http'], {
    input: JSON.stringify({ username: admin, password }), timeout: 30000, env: { ...process.env, DB_NAME },
  });
  assert.equal(child.status, 0, 'production HTTP login and admin dashboard');
}

async function checkHttp() {
  const credentials = JSON.parse(fs.readFileSync(0, 'utf8'));
  const server = require('../../src/app').listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const origin = 'http://127.0.0.1:' + server.address().port;
    const headers = { 'x-forwarded-proto': 'https' };
    const page = await fetch(origin + '/dang-nhap', { headers });
    const token = (await page.text()).match(/name="_csrf" value="([^"]+)"/)[1];
    headers.cookie = page.headers.get('set-cookie').split(';')[0];
    const login = await fetch(origin + '/dang-nhap', {
      method: 'POST', redirect: 'manual', headers,
      body: new URLSearchParams({ ...credentials, _csrf: token }),
    });
    assert.equal(login.status, 302);
    const cookie = login.headers.get('set-cookie');
    assert(cookie.includes('Secure'));
    headers.cookie = cookie.split(';')[0];
    const dashboard = await fetch(origin + '/admin', { headers, redirect: 'manual' });
    assert.equal(dashboard.status, 200);
    await dashboard.text();
  } finally {
    server.close();
  }
}

async function main() {
  const { rows: [target] } = await db.query(
    "SELECT current_database() AS db, current_user AS role, current_setting('cluster_name') AS cluster"
  );
  assert.deepEqual(target, { db: process.env.DB_NAME, role: DB_USER, cluster: DB_USER });
  if (process.argv[2] === 'http') return checkHttp();

  provision('init', [], 1, { ...process.env, DB_HOST: '' });
  provision('init', [], 1, { ...process.env, NODE_ENV: 'development' });
  await db.query('CREATE TABLE unrelated_record (id int PRIMARY KEY); INSERT INTO unrelated_record VALUES (1)');
  assert.match(provision('init', [], 1), /not empty/);
  assert.equal((await db.query('SELECT id FROM unrelated_record WHERE id=1')).rowCount, 1);
  await db.query('DROP TABLE unrelated_record');
  provision('init', [], 0);
  const checked = spawnSync(process.execPath, ['scripts/check-database.js'], { encoding: 'utf8', timeout: 15000 });
  assert.equal(checked.status, 0, checked.stderr);
  const client = await db.pool.connect();
  try {
    await assert.rejects(client.query(fs.readFileSync('database/fixtures/02_seed.sql', 'utf8')),
      /Demo fixtures require a fresh database/);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
  const counts = async () => (await db.query(`
    SELECT (SELECT count(*) FROM khung_gio)::int AS slots,
           (SELECT count(*) FROM tai_khoan)::int AS accounts,
           (SELECT count(*) FROM san_bong)::int AS pitches,
           (SELECT count(*) FROM dat_san)::int AS bookings,
           (SELECT count(*) FROM thanh_toan)::int AS invoices,
           (SELECT count(*) FROM dich_vu)::int AS services`)).rows[0];
  assert.deepEqual(await counts(), { slots: 7, accounts: 0, pitches: 0, bookings: 0, invoices: 0, services: 0 });
  console.log('PASS fresh production schema, operational slots only');

  assert.match(provision('admin', [admin, 'x', 'x'], 1), /Invalid/);
  provision('admin', [admin, password, 'mismatch'], 1);
  provision('admin', ['invalid name', password, password], 1);
  provision('owner', ['owner_test', 'Synthetic owner', password, password], 0);
  assert.match(provision('admin', ['OWNER_TEST', password, password], 1), /already exists/);
  const owner = await auth.authenticate({ username: 'owner_test', password });
  assert.equal(owner.role, 'Chu san');
  provision('admin', [admin, password, password], 0);
  const other = randomBytes(20).toString('hex');
  provision('admin', [admin, other, other], 1);
  provision('admin', ['second_admin', other, other], 1);
  const stored = await db.query('SELECT mat_khau FROM tai_khoan');
  assert.equal(stored.rowCount, 2);
  assert(stored.rows.every(row => auth._private.isBcryptHash(row.mat_khau)));
  assert.equal((await auth.authenticate({ username: admin, password })).role, 'Admin');
  console.log('PASS hashed staff accounts, login, invalid input and duplicate protection');

  const area = await require('../../src/repositories/adminRepository').createArea({
    name: 'Test area', district: 'Test district',
  });
  const ownerRepository = require('../../src/repositories/ownerRepository');
  const pitch = await ownerRepository.createPitch({
    ownerId: owner.ownerId, name: 'Test pitch', address: 'Test street', pitchType: 'San 5 nguoi',
    price: 100000, areaId: area.ma_khu_vuc,
  });
  const customer = await auth.registerCustomer({
    username: 'customer_test', password, confirmPassword: password, fullName: 'Test customer',
    phone: '0' + '1'.repeat(9),
  });
  assert.equal(customer.customerId, 'KH01');
  const { rows: [date] } = await db.query('SELECT (current_date + 2)::text AS booking_date');
  const booking = await require('../../src/repositories/bookingRepository').createBooking({
    customerId: customer.customerId, pitchId: pitch.ma_san, slotId: 'KG01', bookingDate: date.booking_date,
  });
  await ownerRepository.confirmBooking({ bookingId: booking.ma_dat_san, ownerId: owner.ownerId });
  await require('../../src/repositories/paymentRepository').payInvoice({
    bookingId: booking.ma_dat_san, customerId: customer.customerId,
  });
  const before = await counts();
  assert.equal(before.invoices, 1);
  checkStartup();
  checkStartup();
  assert.match(provision('init', [], 1), /not empty/);
  assert.deepEqual(await counts(), before);
  const paid = await db.query("SELECT 1 FROM thanh_toan WHERE ma_dat_san=$1 AND trang_thai_thanh_toan='Da thanh toan'",
    [booking.ma_dat_san]);
  assert.equal(paid.rowCount, 1);
  console.log('PASS booking/payment without demo, repeated startup, secure admin HTTP and reset refusal');

  // Reconstruct a pre-001 pitch table on this disposable target only.
  await db.query('ALTER TABLE san_bong DROP COLUMN image_url');
  const migration = fs.readFileSync('database/migrations/001_add_pitch_image_url.sql', 'utf8');
  await db.query(migration);
  await db.query(migration);
  const restored = await db.query('SELECT image_url FROM san_bong WHERE ma_san=$1', [pitch.ma_san]);
  assert.deepEqual(restored.rows, [{ image_url: null }]);
  assert.deepEqual(await counts(), before);
  console.log('PASS migration 001 preserves business records and tolerates replay');

  // Reconstruct the pre-006 layout on this disposable production fixture.
  const searchBody = async () => (await db.query(
    "SELECT pg_get_function_sqlbody('public.fn_pitch_search(text)'::regprocedure) AS body",
  )).rows[0].body;
  const freshBody = await searchBody();
  await db.query(`
    ALTER TABLE san_bong DROP COLUMN ten_san_search, DROP COLUMN dia_chi_search;
    ALTER TABLE khu_vuc DROP COLUMN ten_khu_vuc_search, DROP COLUMN quan_huyen_search;
    DROP FUNCTION public.fn_pitch_search(text);
  `);
  const searchMigration = fs.readFileSync('database/migrations/006_pitch_search.sql', 'utf8');
  await db.query(searchMigration);
  await db.query(searchMigration);
  assert.equal(await searchBody(), freshBody);
  const backfill = await db.query(`
    SELECT ten_san_search, dia_chi_search, ten_khu_vuc_search, quan_huyen_search
    FROM san_bong JOIN khu_vuc USING (ma_khu_vuc) WHERE ma_san=$1`, [pitch.ma_san]);
  assert.deepEqual(backfill.rows, [{
    ten_san_search: 'test pitch', dia_chi_search: 'test street',
    ten_khu_vuc_search: 'test area', quan_huyen_search: 'test district',
  }]);
  assert.deepEqual(await counts(), before);
  console.log('PASS migration 006 backfill and replay preserve business records');
}

main().catch(error => {
  console.error('Provisioning regression failed', error.code || error.name, error.stack?.match(/provision.js:\d+/)?.[0]);
  process.exitCode = 1;
}).finally(() => db.close());
