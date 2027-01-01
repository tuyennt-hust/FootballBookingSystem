const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');

const { DB_HOST, DB_USER, DB_NAME } = process.env;
assert.equal(DB_HOST, '127.0.0.1');
assert.match(DB_USER, /^fb_[a-f0-9]{24}$/);
assert.equal(DB_NAME, DB_USER + '_app');
assert(path.basename(process.cwd()).startsWith(DB_USER));
assert(!fs.existsSync('.env'));
const db = require('../../src/config/database');

function formField(html, name) {
  const field = html.match(new RegExp('name="' + name + '" value="([^"]+)"'));
  assert(field, 'missing form field ' + name);
  return field[1];
}

async function exercise(origin) {
  let cookie = '';
  async function request(url, status, fields) {
    const response = await fetch(origin + url, {
      method: fields ? 'POST' : 'GET', redirect: 'manual', signal: AbortSignal.timeout(12000),
      headers: { cookie, accept: 'text/html' }, body: fields && new URLSearchParams(fields),
    });
    cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie;
    const text = await response.text();
    assert.equal(response.status, status, url + ' expected ' + status + ', received ' + response.status);
    return { text, location: response.headers.get('location') };
  }

  const password = randomBytes(16).toString('hex');
  await db.query(`INSERT INTO tai_khoan VALUES
      ('TK_ADIR','admin_directory',$1,'Admin','Hoat dong'),
      ('TK_CDIR','customer_directory',$1,'Khach hang','Hoat dong')`, [await require('bcryptjs').hash(password, 10)]);
  await db.query("INSERT INTO khach_hang VALUES ('KH_DIR','Đỗ Minh Anh','0900000871','TK_CDIR')");
  const form = await request('/dang-nhap', 200);
  await request('/dang-nhap', 302, { username: 'admin_directory', password, _csrf: formField(form.text, '_csrf') });
  const accounts = '/admin/tai-khoan';
  const target = accounts + '/TK_CDIR';
  const list = await request(accounts + '?q=do+minh+anh&role=Khach+hang&sort=name', 200);
  assert(list.text.includes('customer_directory'));
  assert(!list.text.includes('0900000871'));
  assert((await request(target, 200)).text.includes('KH_DIR'));
  await request(accounts + '/TK_ADIR/khoa', 403);
  const preview = await request(target + '/khoa', 200);
  const _csrf = formField(preview.text, '_csrf');
  const lock = { _csrf, previous: 'Hoat dong', status: 'Bi khoa', revision: formField(preview.text, 'revision'), back: 'q=TK_CDIR' };
  const change = target + '/trang-thai';
  await request(change, 403, { ...lock, _csrf: '' });
  assert.equal((await request(change, 302, lock)).location, accounts + '?q=TK_CDIR');
  const unlock = await request(target + '/mo-khoa', 200);
  await request(change, 302, { _csrf, previous: 'Bi khoa', status: 'Hoat dong', revision: formField(unlock.text, 'revision') });
  await request(change, 409, lock);
  assert.equal((await db.query("SELECT trang_thai FROM tai_khoan WHERE ma_tai_khoan='TK_CDIR'")).rows[0].trang_thai, 'Hoat dong');
  console.log('PASS admin account inspection, search, privacy, protected role, CSRF, stale lock and return filter');

  const areas = '/admin/khu-vuc';
  const values = { name: 'Khu vực kiểm thử', district: 'Quận thử nghiệm', _csrf };
  await request(areas + '/them', 200);
  const invalid = await request(areas, 422, { ...values, name: '  ' });
  assert(invalid.text.includes('aria-invalid="true"') && invalid.text.includes(values.district));
  await request(areas, 302, values);
  const { rows: [area] } = await db.query('SELECT ma_khu_vuc FROM khu_vuc WHERE ten_khu_vuc=$1', [values.name]);
  const id = area.ma_khu_vuc;
  const url = areas + '/' + id;
  assert((await request(areas + '?usage=empty&q=kiem+thu&sort=pitches', 200)).text.includes(id));
  const edit = await request(url + '/chinh-sua', 200);
  const revision = formField(edit.text, 'revision');
  await request(url, 302, { ...values, revision, name: 'Khu vực đã sửa' });
  await request(url, 409, { ...values, revision });
  const previewDelete = await request(url + '/xoa', 200);
  assert(previewDelete.text.includes('Khu vực đã sửa'));
  const remove = { _csrf, confirm: 'yes', revision: formField(previewDelete.text, 'revision') };
  await request(url + '/xoa', 302, { _csrf, revision: remove.revision });
  await request(url + '/xoa', 200);

  // A new foreign key takes a key-share lock. The delete must wait and then see the new pitch.
  const gate = await db.pool.connect();
  let blocked;
  try {
    await gate.query('BEGIN');
    await gate.query(`INSERT INTO san_bong(ma_san,ten_san,loai_san,gia_thue,ma_chu_san,ma_khu_vuc)
      SELECT 'SADIR','Sân kiểm thử','San 5 nguoi',100000,ma_chu_san,$1 FROM chu_san LIMIT 1`, [id]);
    blocked = request(url + '/xoa', 302, remove);
    const deadline = Date.now() + 7000;
    while (true) {
      const lockWait = await db.query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND cardinality(pg_blocking_pids(pid)) > 0 AND query LIKE '%FROM khu_vuc%FOR UPDATE%'`);
      if (lockWait.rowCount) break;
      assert(Date.now() < deadline, 'area deletion did not wait on the pitch reference');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    await gate.query('COMMIT');
  } finally {
    await gate.query('ROLLBACK');
    gate.release();
    await blocked;
  }
  const referenced = await request(url + '/xoa', 200);
  assert(referenced.text.includes('/admin/san-bong?area=' + id));
  assert(!referenced.text.includes('name="confirm"'));
  await db.query("DELETE FROM san_bong WHERE ma_san='SADIR'");
  await request(url + '/xoa', 302, remove);
  await request(url + '/xoa', 404);
  console.log('PASS area CRUD, normalized search, invalid form, stale edit and concurrent pitch reference');
}

async function run() {
  const { rows } = await db.query("SELECT current_database() AS db, current_user AS role, current_setting('cluster_name') AS cluster");
  assert.deepEqual(rows, [{ db: DB_NAME, role: DB_USER, cluster: DB_USER }]);
  const server = require('../../src/app').listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    await exercise('http://127.0.0.1:' + server.address().port);
  } finally {
    server.close();
    await db.query("DELETE FROM web_session WHERE sess->'user'->>'accountId'='TK_ADIR'");
    await db.query("DELETE FROM khach_hang WHERE ma_khach_hang='KH_DIR'");
    await db.query("DELETE FROM tai_khoan WHERE ma_tai_khoan IN ('TK_ADIR','TK_CDIR')");
  }
}
run().catch(error => {
  console.error('FAIL admin directory', error.message);
  process.exitCode = 1;
}).finally(() => db.close());
