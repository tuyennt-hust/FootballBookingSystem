// Limited to the disposable runner's migration database. Keep event precision
// in PostgreSQL when comparing timestamps (JS Date truncates microseconds).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

const { DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME } = process.env;
assert.equal(DB_HOST, '127.0.0.1');
assert.match(DB_USER, /^fb_[0-9a-f]{24}$/);
assert.equal(DB_NAME, DB_USER + '_app');
assert(path.basename(process.cwd()).startsWith(DB_USER));
const database = DB_USER + '_mig';
const client = new Client({ host: DB_HOST, port: Number(DB_PORT), user: DB_USER, password: DB_PASSWORD, database });
const query = (sql, params) => client.query(sql, params);
const row = async (sql, ...params) => (await query(sql, params)).rows[0];
const events = id => row(`
  SELECT extract(epoch FROM thoi_diem_tao) AS created,
         extract(epoch FROM thoi_diem_xac_nhan) AS confirmed,
         extract(epoch FROM thoi_diem_huy) AS cancelled,
         extract(epoch FROM thoi_diem_thanh_toan) AS paid
    FROM dat_san JOIN thanh_toan USING(ma_dat_san) WHERE ma_dat_san = $1`, id);

async function lifecycle() {
  await client.connect();
  const target = await row("SELECT current_database() AS db, current_user AS role, current_setting('cluster_name') AS cluster");
  assert.deepEqual(target, { db: database, role: DB_USER, cluster: DB_USER });
  const history = () => row(`
    SELECT count(*)::int AS n, count(*) FILTER (WHERE num_nonnulls(thoi_diem_tao, thoi_diem_xac_nhan,
      thoi_diem_huy, thoi_diem_thanh_toan)>0)::int AS stamped
    FROM dat_san JOIN thanh_toan USING(ma_dat_san)`);
  assert.deepEqual(await history(), { n: 120, stamped: 0 });
  await query(`
    UPDATE dat_san SET trang_thai_dat=trang_thai_dat, thoi_diem_tao=now(), thoi_diem_huy=now();
    UPDATE thanh_toan SET tong_tien=tong_tien, thoi_diem_thanh_toan=now()`);
  assert.deepEqual(await history(), { n: 120, stamped: 0 });

  await query("SET TIME ZONE 'America/New_York'");
  const book = async (id, days) => {
    const { result } = await row(`SELECT fn_dat_san_bong($1,'KH01','S01','KG01',
      (clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + $2::int) AS result`, id, days);
    assert.equal(result, 'Dat san thanh cong');
    const stamp = await events(id);
    assert(stamp.created);
    assert.deepEqual(stamp, { created: stamp.created, confirmed: null, cancelled: null, paid: null });
    return stamp;
  };
  await query('BEGIN');
  await book('LIFE0', 40);
  await query('ROLLBACK');
  assert.equal(await events('LIFE0'), undefined);

  const first = await book('LIFE1', 41);
  await query("SELECT fn_huy_don_dat_san('LIFE1')");
  const cancelled = await events('LIFE1');
  assert(cancelled.cancelled >= first.created);
  assert.deepEqual(cancelled, { ...first, cancelled: cancelled.cancelled });
  await query("SELECT fn_huy_don_dat_san('LIFE1')");
  assert.deepEqual(await events('LIFE1'), cancelled);

  for (const id of ['LIFE2','LIFE3']) {
    const created = await book(id, id === 'LIFE2' ? 42 : 43);
    const confirm = () => row('SELECT fn_xac_nhan_don_dat_san($1) AS result', id);
    assert.equal((await confirm()).result, 'Xac nhan don dat san thanh cong');
    const active = await events(id);
    assert(active.confirmed >= created.created);
    assert.notEqual((await confirm()).result, 'Xac nhan don dat san thanh cong');
    await query('UPDATE dat_san SET thoi_diem_xac_nhan = NULL WHERE ma_dat_san=$1', [id]);
    assert.deepEqual(await events(id), active);
    if (id === 'LIFE2') {
      await query('SELECT fn_huy_don_dat_san($1)', [id]);
      const after = await events(id);
      assert(after.cancelled >= active.confirmed);
      assert.deepEqual(after, { ...active, cancelled: after.cancelled });
    } else {
      const pay = () => row('SELECT fn_thanh_toan_hoa_don($1) AS result', id);
      await query('BEGIN');
      await pay();
      assert((await events(id)).paid);
      await assert.rejects(query('SELECT 1/0'), { code: '22012' });
      await query('ROLLBACK');
      assert.deepEqual(await events(id), active);
      assert.equal((await pay()).result, 'Thanh toan hoa don thanh cong');
      const paid = await events(id);
      assert(paid.paid >= active.confirmed);
      assert.notEqual((await pay()).result, 'Thanh toan hoa don thanh cong');
      await query("SET TIME ZONE 'Asia/Ho_Chi_Minh'");
      await query(fs.readFileSync('database/migrations/008_booking_payment_lifecycle.sql', 'utf8'));
      assert.deepEqual(await events(id), paid);
    }
  }
  console.log('PASS 008 historical NULL, first event, replay, rollback, repeat actions and session timezones');
}

lifecycle().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => client.end());
