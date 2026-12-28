const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const { DB_HOST, DB_NAME, DB_USER } = process.env;
assert.equal(DB_HOST,'127.0.0.1');
assert.match(DB_USER,/^fb_[0-9a-f]{24}$/);
assert.equal(DB_NAME,DB_USER+'_app');
assert(path.basename(process.cwd()).startsWith(DB_USER));
assert(!fs.existsSync('.env'));
const db = require('../../src/config/database');
const password = randomBytes(18).toString('hex');
let origin;

async function request(session, route, expected, body) {
  const res = await fetch(origin+route, {
    redirect:'manual', signal:AbortSignal.timeout(10000),
    headers:{cookie:session.cookie || '', 'content-type':'application/json'},
    method:body ? 'POST':'GET', body:body && JSON.stringify(body)
  });
  const cookie = res.headers.get('set-cookie');
  if (cookie) session.cookie = cookie.split(';')[0];
  const text = await res.text();
  assert.equal(res.status,expected,route+' returned '+res.status+' expected '+expected);
  console.log(res.status,route);
  if (!route.startsWith('/api/')) return text;
  const response = JSON.parse(text);
  assert.equal(response.success,expected<400);
  return response.data;
}

async function login(username) {
  const session = {};
  const page = await request(session,'/dang-nhap',200);
  const old = session.cookie;
  const token = page.match(/name="_csrf" value="([^"]+)"/)[1];
  await request(session,'/dang-nhap',302,{username,password,_csrf:token});
  assert.notEqual(session.cookie,old);
  await request({cookie:old},'/api/auth/me',401);
  session.token = (await request(session,'/api/auth/csrf',200)).csrfToken;
  return session;
}

async function browserBaseline(sessions) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(),'football-browser-'));
  console.log('Screenshots',out);
  const browser = await require('playwright-core').chromium.launch({channel:'chrome'});
  const records = [];
  try {
    for (const [role,route] of Object.entries({guest:'/',customer:'/lich-su-dat-san',owner:'/chu-san',admin:'/admin'})) {
      const context = await browser.newContext();
      await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
      if (sessions[role]) {
        const [name,value] = sessions[role].cookie.split('=');
        await context.addCookies([{name,value,url:origin}]);
      }
      const page = await context.newPage();
      for (const width of [320,390,768,1440]) {
        await page.setViewportSize({width,height:900});
        const response = await page.goto(origin+route);
        assert.equal(response.status(),200);
        assert.equal(page.url(),origin+route);
        const file = role+'-'+width+'.png';
        await page.screenshot({path:path.join(out,file),fullPage:true});
        records.push({role,route,width,status:response.status(),file});
        fs.writeFileSync(path.join(out,'routes.json'),JSON.stringify(records,null,2));
      }
      await context.close();
    }
  } finally { await browser.close(); }
}

async function characterize(slot) {
  const registration = await db.pool.connect();
  try {
    await registration.query('BEGIN');
    await registration.query(`INSERT INTO tai_khoan
      (ma_tai_khoan,ten_dang_nhap,mat_khau,vai_tro,trang_thai)
      VALUES ('TK_KH99','probe99','disabled','Khach hang','Bi khoa')`);
    await registration.query("INSERT INTO khach_hang VALUES ('KH99','Probe',NULL,'TK_KH99')");
    await registration.query('SELECT fn_sync_khach_hang_seq()');
    const r100 = await registration.query(
      "SELECT fn_dang_ky_khach_hang('probe100',$1,'Probe 100','0900000000') AS result",
      [password]
    );
    assert.equal(r100.rows[0].result, 'Dang ky khach hang thanh cong: KH100');
    const row100 = await registration.query(
      "SELECT k.ma_khach_hang,k.ma_tai_khoan FROM khach_hang k JOIN tai_khoan t USING(ma_tai_khoan) WHERE t.ten_dang_nhap='probe100'"
    );
    assert.deepEqual(row100.rows, [{ ma_khach_hang: 'KH100', ma_tai_khoan: 'TK_KH100' }]);
    console.log('PASS A2: registration after KH99 allocates KH100/TK_KH100 without truncation');
  } finally {
    await registration.query('ROLLBACK');
    registration.release();
  }
  const c1 = await db.pool.connect();
  const c2 = await db.pool.connect();
  try {
    await c1.query('BEGIN');
    await c1.query("SET LOCAL lock_timeout='5s'");
    const { rows: [{ pid: pid1 }] } = await c1.query('SELECT pg_backend_pid() AS pid');
    const r1 = await c1.query("SELECT fn_dat_san_bong('DS_PROBE1','KH01',$1,$2,$3) AS result",
      [slot.pitchId, slot.slotId, slot.date]);
    assert.equal(r1.rows[0].result, 'Dat san thanh cong');

    await c2.query('BEGIN');
    await c2.query("SET LOCAL lock_timeout='5s'");
    const p2 = c2.query("SELECT fn_dat_san_bong('DS_PROBE2','KH02',$1,$2,$3) AS result",
      [slot.pitchId, slot.slotId, slot.date]);
    p2.catch(() => {});
    let sawWait = false;
    for (let i = 0; i < 80; i += 1) {
      const { rows } = await db.query(
        "SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND $1 = ANY(pg_blocking_pids(pid))",
        [pid1]
      );
      if (rows.length > 0) { sawWait = true; break; }
      await new Promise((r) => setTimeout(r, 25));
    }
    assert(sawWait, 'second direct SQL booking must block on lock held by first transaction');
    await c1.query('ROLLBACK');
    const r2 = await p2;
    assert.equal(r2.rows[0].result, 'Dat san thanh cong');
    await c2.query('ROLLBACK');
    console.log('PASS A3: concurrent direct SQL write blocked on first transaction and succeeded only after rollback');
  } finally {
    await c1.query('ROLLBACK').catch(() => {});
    await c2.query('ROLLBACK').catch(() => {});
    c1.release();
    c2.release();
  }
}

async function exercise() {
  const health = await fetch(origin+'/api/health');
  assert.equal(health.status, 200);
  const payload = await health.json();
  assert.equal(payload.success, true);
  assert.equal(payload.data.application.version, require('../../package.json').version);
  assert.equal(payload.data.database.connected, true);
  assert.equal(payload.data.database.name, DB_NAME);
  assert.equal(payload.data.database.user, DB_USER);
  assert(Number.isFinite(Date.parse(payload.data.database.serverTime)));

  // A real failed statement must roll back earlier work on the same connection.
  const totals = "SELECT tong_tien, tong_tien_san, tong_tien_dich_vu FROM thanh_toan WHERE ma_dat_san = 'DS001'";
  const before = await db.query(totals);
  await assert.rejects(db.withTransaction(async client => {
    const update = await client.query("UPDATE thanh_toan SET tong_tien = tong_tien + 1 WHERE ma_dat_san = 'DS001'");
    assert.equal(update.rowCount, 1);
    await client.query('SELECT 1/0');
  }), { code: '22012' });
  assert.deepEqual((await db.query(totals)).rows, before.rows);
  console.log('PASS transaction rollback preserves invoice totals');
  const hash = await require('bcryptjs').hash(password,10);
  await db.query('UPDATE tai_khoan SET mat_khau=$1',[hash]);
  const {rows:[fixture]} = await db.query(`
    SELECT sb.ma_san AS pitch, o.ten_dang_nhap AS owner,
      (SELECT ten_dang_nhap FROM tai_khoan WHERE vai_tro='Admin' AND trang_thai='Hoat dong' LIMIT 1) AS admin,
      (SELECT array_agg(t.ten_dang_nhap ORDER BY k.ma_khach_hang) FROM khach_hang k JOIN tai_khoan t USING(ma_tai_khoan)
        WHERE t.trang_thai='Hoat dong') AS customers,
      ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date+3)::text AS day, kg.ma_khung_gio AS slot
    FROM san_bong sb JOIN chu_san cs USING(ma_chu_san) JOIN tai_khoan o ON o.ma_tai_khoan=cs.ma_tai_khoan
    CROSS JOIN khung_gio kg WHERE sb.trang_thai='Hoat dong' AND o.trang_thai='Hoat dong'
    AND NOT EXISTS (SELECT FROM dat_san d WHERE d.ma_san=sb.ma_san AND d.ma_khung_gio=kg.ma_khung_gio
      AND d.ngay_dat=(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date+3)
    ORDER BY sb.ma_san,kg.ma_khung_gio LIMIT 1`);
  const slot = {pitchId:fixture.pitch,date:fixture.day,slotId:fixture.slot};
  await characterize(slot);
  await request({},'/api/auth/me',401);
  const customer = await login(fixture.customers[0]);
  const other = await login(fixture.customers[1]);
  const owner = await login(fixture.owner);
  const admin = await login(fixture.admin);
  for (const [route, session] of [
    ['auth', {}], ['bookings', {}], ['customers', {}], ['payments', {}],
    ['pitches', {}], ['owners', owner], ['admin', admin],
  ]) {
    const data = await request(session, '/api/' + route + '/status', 200);
    assert.deepEqual(Object.keys(data), ['server_time']);
    assert(Number.isFinite(Date.parse(data.server_time)));
  }
  const post = (s,url,status,body={})=>request(s,url,status,{...body,_csrf:s.token});
  await request(customer,'/api/owners/dashboard',403);
  await request(owner,'/api/bookings',403);
  await request(customer,'/api/bookings',403,slot);
  const book = async()=> (await post(customer,'/api/bookings',201,slot)).ma_dat_san;
  const first = await book();
  await post(customer,'/api/bookings',409,slot);
  await request(other,'/api/bookings/'+first,404);
  await post(other,'/api/bookings/'+first+'/cancel',404);
  await post(customer,'/api/bookings/'+first+'/cancel',200);
  await post(customer,'/api/payments/'+first+'/pay',409);
  const second = await book();
  assert.notEqual(first,second);
  const pay = '/api/payments/'+second+'/pay';
  await request(other,'/api/payments/'+second,404);
  await post(customer,pay,409);
  await post(owner,'/api/owners/bookings/'+second+'/confirm',200);
  await post(customer,pay,200);
  await post(customer,'/api/payments/'+second+'/services',409,{serviceId:'DV01',quantity:1});
  await post(customer,pay,409);
  await post(customer,'/api/bookings/'+second+'/cancel',409);
  const paid = await db.query('SELECT trang_thai_thanh_toan FROM thanh_toan WHERE ma_dat_san=$1',[second]);
  assert.equal(paid.rows[0].trang_thai_thanh_toan,'Da thanh toan');
  if (process.argv.includes('--browser')) await browserBaseline({customer,owner,admin});
  const stale = {cookie:customer.cookie};
  await post(customer,'/dang-xuat',302);
  await request(stale,'/api/auth/me',401);
  console.log('PASS HTTP');
}

async function main() {
  const check = await db.query("SELECT current_database() AS db,current_user AS role,current_setting('cluster_name') AS cluster");
  assert.deepEqual(check.rows,[{db:DB_NAME,role:DB_USER,cluster:DB_USER}]);
  const server = require('../../src/app').listen(0,'127.0.0.1');
  await once(server,'listening');
  origin = 'http://127.0.0.1:'+server.address().port;
  try { await exercise(); } finally { server.close(); }
}
main().finally(()=>db.close()).catch(e=>{console.error(e.message); process.exitCode=1;});
