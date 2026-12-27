const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DB_USER, DB_HOST, DB_NAME } = process.env;
assert.equal(DB_HOST, '127.0.0.1');
assert.match(DB_USER, /^fb_[0-9a-f]{24}$/);
assert.equal(DB_NAME, DB_USER + '_app');
assert(path.basename(process.cwd()).startsWith(DB_USER));
assert(!fs.existsSync('.env'));
process.env.DB_NAME = DB_USER + '_edge';
const db = require('../../src/config/database');
const pitches = require('../../src/repositories/pitchRepository');

async function booking() {
  const { rows: [{ ma_san: pitch }, { ma_san: other }] } = await db.query(
    "SELECT ma_san FROM san_bong WHERE trang_thai='Hoat dong' ORDER BY ma_san LIMIT 2");
  const day = '2099-05-01';
  const available = async () => (await pitches.findAvailability(pitch, day))
    .find(row => row.ma_khung_gio === 'KG01').con_trong;
  const book = async (id, p = pitch, slot = 'KG01', date = day) =>
    (await db.query("SELECT fn_dat_san_bong($1,'KH01',$2,$3,$4) AS result", [id,p,slot,date])).rows[0].result;
  assert.equal(await available(), true);
  await book('EDGE1');
  assert.equal(await available(), false);
  await db.query("UPDATE dat_san SET trang_thai_dat=NULL WHERE ma_dat_san='EDGE1'");
  for (const upgrade of [false,true]) {
    if (upgrade) await db.query(fs.readFileSync('database/migrations/004_booking_null_occupancy.sql','utf8'));
    assert.equal(await available(), false);
    assert.match(await book('EDGE2'), /San da duoc dat/);
  }
  await book('EDGE3', other);
  await book('EDGE4', pitch, 'KG02');
  await book('EDGE5', pitch, 'KG01', '2099-05-02');
  assert.equal((await db.query("SELECT 1 FROM dat_san WHERE ma_dat_san LIKE 'EDGE%'")).rowCount, 4);
  await assert.rejects(db.query("UPDATE dat_san SET ma_khung_gio='KG01' WHERE ma_dat_san='EDGE4'"), /San da duoc dat/);
  await db.query("UPDATE dat_san SET trang_thai_dat='Da huy' WHERE ma_dat_san='EDGE1'");
  assert.equal(await available(), true);
  await book('EDGE2');
  assert.equal(await available(), false);
  await assert.rejects(db.query("UPDATE dat_san SET trang_thai_dat=NULL WHERE ma_dat_san='EDGE1'"), /San da duoc dat/);
  console.log('PASS M2 fresh and upgraded occupancy, cancellation, reactivation and independent keys');
}

function check(expected) {
  const result = require('node:child_process').spawnSync(process.execPath, ['scripts/check-database.js'],
    { encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, expected ? 1 : 0, (expected || 'valid database') + ' ' + result.stderr);
  if (expected) assert(result.stderr.includes(expected), result.stderr);
}

async function validation() {
  await db.query('CREATE TABLE unrelated(id integer)');
  const snapshot = async () => (await db.query(`
    SELECT last_value, is_called, (SELECT count(*) FROM dat_san) AS bookings,
      (SELECT count(*) FROM tai_khoan) AS accounts FROM seq_khach_hang_id`)).rows;
  const before = await snapshot();
  check();
  assert.deepEqual(await snapshot(), before);
  for (const [damage, diagnostic, repair] of [
    ['ALTER VIEW v_san_it_dat RENAME TO hidden','v_san_it_dat','ALTER VIEW hidden RENAME TO v_san_it_dat'],
    ['ALTER FUNCTION fn_xoa_san_bong(varchar) RENAME TO hidden','fn_xoa_san_bong',
      'ALTER FUNCTION hidden(varchar) RENAME TO fn_xoa_san_bong'],
    ["ALTER FUNCTION fn_xoa_san_bong(varchar) RENAME TO hidden; CREATE FUNCTION fn_xoa_san_bong(int) RETURNS text LANGUAGE sql AS 'SELECT NULL::text'",
      'fn_xoa_san_bong','DROP FUNCTION fn_xoa_san_bong(int); ALTER FUNCTION hidden(varchar) RENAME TO fn_xoa_san_bong'],
    ['ALTER TABLE dat_san DISABLE TRIGGER tg_tao_hoa_don','tg_tao_hoa_don','ALTER TABLE dat_san ENABLE TRIGGER tg_tao_hoa_don'],
    ['DROP INDEX uq_dat_san_active_slot','uq_dat_san_active_slot',
      "CREATE UNIQUE INDEX uq_dat_san_active_slot ON dat_san(ma_san,ngay_dat,ma_khung_gio) WHERE trang_thai_dat IS DISTINCT FROM 'Da huy'"],
  ]) {
    await db.query(damage);
    check(diagnostic);
    await db.query(repair);
  }
  check();
  console.log('PASS M4 read-only validator and negative catalog cases');
}

async function sequence() {
  const migration = fs.readFileSync('database/migrations/002_customer_id_sequence.sql','utf8');
  const client = await db.pool.connect();
  const query = sql => client.query(sql);
  const state = async () => (await query('SELECT last_value, is_called FROM seq_khach_hang_id')).rows[0];
  const ids = async () => (await query('SELECT ma_khach_hang, ma_tai_khoan FROM khach_hang ORDER BY 1')).rows;
  async function refused(pattern) {
    await assert.rejects(query(migration), pattern);
    await query('ROLLBACK');
  }
  try {
    const before = await ids();
    for (const [damage, repair] of [
      ['INCREMENT 2','INCREMENT 1'], ['CYCLE','NO CYCLE'], ['CACHE 2','CACHE 1'],
      ['OWNED BY unrelated.id','OWNED BY NONE'],
    ]) {
      await query('ALTER SEQUENCE seq_khach_hang_id ' + damage);
      const original = await state();
      check('seq_khach_hang_id');
      await refused(/Incompatible public.seq_khach_hang_id/);
      assert.deepEqual(await state(), original);
      await query('ALTER SEQUENCE seq_khach_hang_id ' + repair);
    }
    await query('ALTER SEQUENCE seq_khach_hang_id RENAME TO saved; CREATE TABLE seq_khach_hang_id(id int)');
    check('seq_khach_hang_id');
    await refused(/Incompatible public.seq_khach_hang_id/);
    await query('DROP TABLE seq_khach_hang_id; ALTER SEQUENCE saved RENAME TO seq_khach_hang_id');
    await query("SELECT setval('seq_khach_hang_id',1,false)");
    check('behind existing IDs');
    await query(migration);
    check();
    const synced = await state();
    assert.equal(synced.is_called, true);
    await query("SELECT setval('seq_khach_hang_id'," + synced.last_value + ",false)");
    check('behind existing IDs');
    await query(migration);
    assert.deepEqual(await state(), synced);
    await query("SELECT setval('seq_khach_hang_id',999999999999999,false)");
    await query(migration);
    await query(migration);
    check();
    assert.deepEqual(await state(), { last_value: '999999999999999', is_called: false });
    await query("SELECT nextval('seq_khach_hang_id')");
    check('capacity exhausted');
    await refused(/capacity exhausted/);
    assert.deepEqual(await ids(), before);
    console.log('PASS M7 incompatible shape, ownership, position, replay, exhaustion and preserved IDs');
  } finally {
    client.release(true);
  }
}

async function main() {
  const { rows: [target] } = await db.query(
    "SELECT current_database() AS db, current_user AS role, current_setting('cluster_name') AS cluster");
  assert.deepEqual(target, { db: process.env.DB_NAME, role: DB_USER, cluster: DB_USER });
  await booking();
  await validation();
  await sequence();
}

main().catch(error => {
  console.error(error.code || 'failure', error.stack.split('\n').filter(line => line.includes('edges.js')));
  process.exitCode = 1;
}).finally(() => db.close());
