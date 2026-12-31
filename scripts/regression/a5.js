const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');

const { DB_HOST, DB_NAME, DB_USER } = process.env;
assert.equal(DB_HOST, '127.0.0.1');
assert.match(DB_USER, /^fb_[0-9a-f]{24}$/);
assert.equal(DB_NAME, `${DB_USER}_app`);
assert(path.basename(process.cwd()).startsWith(DB_USER));
assert(!fs.existsSync('.env'), 'regression must never load local .env');

const db = require('../../src/config/database');
const password = randomBytes(18).toString('hex');
let origin;

async function req(session, route, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(origin + route, {
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
    method: body !== undefined ? 'POST' : method,
    headers: {
      cookie: session.cookie || '',
      'content-type': 'application/json',
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) {
    session.lastSetCookie = setCookie;
    const pair = setCookie.split(';')[0];
    if (pair.endsWith('=')) session.cookie = '';
    else session.cookie = pair;
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, text, json, headers: res.headers, setCookie };
}

async function getLoginCsrf(session) {
  const page = await req(session, '/dang-nhap');
  assert.equal(page.status, 200);
  const match = page.text.match(/name="_csrf" value="([^"]+)"/);
  assert(match, 'expected CSRF token on login form');
  return match[1];
}

async function login(username, pw = password) {
  const session = {};
  const token = await getLoginCsrf(session);
  const oldCookie = session.cookie;
  const res = await req(session, '/dang-nhap', {
    body: { username, password: pw, _csrf: token },
  });
  assert.equal(res.status, 302, `expected 302 login for ${username}, got ${res.status}`);
  assert.notEqual(session.cookie, oldCookie, 'session ID must rotate on login');
  assert(res.setCookie.includes('HttpOnly'), 'session cookie must set HttpOnly');
  assert(res.setCookie.includes('SameSite=Lax'), 'session cookie must set SameSite=Lax');
  assert(res.setCookie.includes('Path=/'), 'session cookie must set Path=/');

  const oldCheck = await req({ cookie: oldCookie }, '/api/auth/me');
  assert.equal(oldCheck.status, 401, 'pre-login session cookie must be invalidated');

  const csrfRes = await req(session, '/api/auth/csrf');
  assert.equal(csrfRes.status, 200);
  session.token = csrfRes.json.data.csrfToken;
  assert.notEqual(session.token, token, 'CSRF token must rotate on login');
  return session;
}

// Inject a failure after both writes, before COMMIT. This isolated server has
// no parallel clients during the fault. Exercise the real rollback and HTTP path.
async function checkPasswordRollback(session, credentials) {
  const original = db.withTransaction;
  let reachedCommit = false;
  try {
    db.withTransaction = work => original(async client => {
      const changed = await work(client);
      const result = await client.query(
        "SELECT 1 FROM web_session WHERE sess->'user'->>'accountId' = 'TK_A5_LEG'",
      );
      reachedCommit = changed === true && result.rowCount === 0;
      throw new Error('A5 simulated pre-commit failure');
    });
    const response = await req(session, '/tai-khoan/bao-mat', {
      body: { ...credentials, _csrf: session.token },
    });
    assert(reachedCommit);
    assert.equal(response.status, 500);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert(!response.text.includes(credentials.newPassword));
  } finally {
    db.withTransaction = original;
  }
  assert.equal((await req(session, '/api/auth/me')).status, 200);
  console.log('PASS A5 pre-commit failure rolls back credential change and session deletion');
}

async function checkCustomerUpdates(username, currentPassword) {
  const { rows: [other] } = await db.query(
    `SELECT ten_dang_nhap FROM tai_khoan JOIN khach_hang USING (ma_tai_khoan)
     WHERE ten_dang_nhap <> $1 AND trang_thai = 'Hoat dong' AND vai_tro = 'Khach hang' LIMIT 1`, [username],
  );
  const unrelated = await login(other.ten_dang_nhap);
  const sessions = await Promise.all([login(username, currentPassword), login(username, currentPassword)]);
  const [first, second] = sessions;
  const spectator = await login(username, currentPassword);
  const edit = '/tai-khoan/chinh-sua';
  const security = '/tai-khoan/bao-mat';
  assert.equal((await req(first, '/api/customers/summary')).headers.get('cache-control'), 'no-store');
  assert.equal((await req(first, edit, { body: {} })).status, 403);
  const page = await req(first, edit);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.equal((await req(first, security)).headers.get('cache-control'), 'no-store');
  const profileVersion = page.text.match(/name="profileVersion" value="([^"]+)"/)?.[1];
  assert(profileVersion);
  const payload = {
    fullName: 'Nguyễn An', phone: '0901234567', profileVersion, role: 'Admin', customerId: 'KH_OTHER',
  };
  const edits = await Promise.all(sessions.map((session, index) =>
    req(session, edit, { body: { ...payload, _csrf: session.token, fullName: payload.fullName + index } })));
  assert.deepEqual(edits.map(r => r.status).sort(), [302, 409]);
  const updated = (await req(second, '/api/auth/me')).json.data;
  assert.equal(updated.fullName, payload.fullName + edits.findIndex(r => r.status === 302));
  assert.equal(updated.role, 'Khach hang');
  assert.equal(updated.customerId, 'KH_A5_LEG');
  const home = await req(spectator, '/');
  assert.equal(home.headers.get('cache-control'), 'no-store');
  assert(home.text.includes(updated.fullName), 'public header must refresh another session after editing');
  assert.equal('credentialVersion' in updated, false);
  const newPassword = randomBytes(20).toString('hex') + 'á'.repeat(16);
  assert.equal(Buffer.byteLength(newPassword), 72);
  const credentials = { currentPassword, newPassword, confirmPassword: newPassword };
  assert.equal((await req(first, security, { body: credentials })).status, 403);
  const failed = await req(first, security, { body: { ...credentials, _csrf: first.token, currentPassword: 'bad' } });
  assert.equal(failed.status, 422);
  assert(!failed.text.includes(newPassword));
  await checkPasswordRollback(first, credentials);
  // Snapshot synthetic sessions in memory to simulate delayed session store
  // writes arriving after the credential change. Never log these rows.
  const sessionSql = "SELECT sid, sess, expire FROM web_session WHERE sess->'user'->>'accountId' = 'TK_A5_LEG'";
  const snapshot = await db.query(sessionSql);
  assert(snapshot.rowCount >= 3);
  const cookies = sessions.map(s => s.cookie);
  const results = await Promise.all(sessions.map(s =>
    req(s, security, { body: { ...credentials, _csrf: s.token } })));
  assert.deepEqual(results.map(r => r.status).sort(), [302, 409]);
  assert.equal(results.find(r => r.status === 302).headers.get('location'), '/dang-nhap?passwordChanged=1');
  assert.equal((await db.query(sessionSql)).rowCount, 0);
  for (const row of snapshot.rows) {
    await db.query('INSERT INTO web_session (sid, sess, expire) VALUES ($1, $2, $3)',
      [row.sid, row.sess, row.expire]);
  }
  for (const cookie of cookies) assert.equal((await req({ cookie }, '/api/auth/me')).status, 401);
  const stalePage = await req(spectator, '/tai-khoan');
  assert.equal(stalePage.status, 302);
  assert.equal(stalePage.headers.get('location'), '/dang-nhap?sessionExpired=1');
  console.log('PASS A5 late session writes cannot authorize HTML or API requests');
  assert.equal((await req(unrelated, '/api/auth/me')).status, 200);
  const old = {};
  const rejected = await req(old, '/dang-nhap', {
    body: { username, password: currentPassword, _csrf: await getLoginCsrf(old) },
  });
  assert.equal(rejected.status, 401);
  const oversized = {};
  assert.equal((await req(oversized, '/dang-nhap', {
    body: { username, password: newPassword + 'a', _csrf: await getLoginCsrf(oversized) },
  })).status, 401);
  const fresh = await login(username, newPassword);
  console.log('PASS A5 72-byte UTF-8 credential accepted, 73-byte prefix extension rejected');
  await db.query("UPDATE tai_khoan SET trang_thai = NULL WHERE ma_tai_khoan = 'TK_A5_LEG'");
  assert.equal((await req(fresh, '/api/auth/me')).status, 403);
  const inactive = {};
  assert.equal((await req(inactive, '/dang-nhap', {
    body: { username, password: newPassword, _csrf: await getLoginCsrf(inactive) },
  })).status, 403);
  await req(unrelated, '/dang-xuat', { body: { _csrf: unrelated.token } });
  console.log('PASS customer profile and password races, CSRF, scoped session revocation and inactive status');
}

async function checkOwnerLock(admin, adminUser) {
  const { rows: [owner] } = await db.query(`
    SELECT tk.ma_tai_khoan AS id, tk.ten_dang_nhap AS username, sb.ma_san AS pitch
    FROM tai_khoan tk JOIN chu_san cs USING (ma_tai_khoan) JOIN san_bong sb USING (ma_chu_san)
    WHERE tk.trang_thai = 'Hoat dong' AND sb.trang_thai = 'Hoat dong'
    ORDER BY sb.ma_san LIMIT 1`);
  const operator = await login(owner.username);
  const other = await login(adminUser);
  const path = '/api/admin/accounts/' + owner.id + '/status';
  const preview = '/admin/tai-khoan/' + owner.id + '/khoa';
  const change = (session, status) => req(session, path, { body: { status, _csrf: session.token } });
  const snapshots = async () => (await db.query(`
    SELECT ds.*, tt.* FROM dat_san ds JOIN thanh_toan tt USING (ma_dat_san)
    WHERE ds.ma_dat_san='DS9876123'`)).rows;
  await db.query("SELECT fn_dat_san_bong('DS9876123','KH_A5_LEG',$1,'KG01',current_date+400)", [owner.pitch]);
  try {
    const before = await snapshots();
    assert.equal(before.length, 1);
    const page = await req(admin, preview);
    assert.equal(page.status, 200);
    assert(page.text.includes('DS9876123'));
    assert.equal((await req(operator, preview)).status, 403);
    const list = await req(admin, '/api/admin/accounts');
    assert.equal(list.status, 200);
    assert(!list.text.includes('"sdt"'));
    assert.equal((await req(admin, path, { body: { status: 'Bi khoa' } })).status, 403);

    // Both administrators wait on the same target before either can commit.
    const gate = await db.pool.connect();
    let writes;
    try {
      await gate.query('BEGIN');
      await gate.query('SELECT 1 FROM tai_khoan WHERE ma_tai_khoan=$1 FOR UPDATE', [owner.id]);
      writes = Promise.all([change(admin, 'Bi khoa'), change(other, 'Bi khoa')]);
      const deadline = Date.now() + 7000;
      while (true) {
        // Observe from a separate transaction so pg_stat_activity is refreshed.
        const { rows: [r] } = await db.query(`
          SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid)) > 0
            AND query LIKE '%FOR UPDATE OF tk%'`);
        if (r.waiting >= 2) break;
        assert(Date.now() < deadline, 'admin updates did not both reach the target lock');
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    } finally {
      await gate.query('ROLLBACK');
      gate.release();
    }
    for (const response of await writes) assert.equal(response.status, 200);
    assert.equal((await req(operator, '/api/auth/me')).status, 401);
    assert.deepEqual(await snapshots(), before);
    assert.equal((await change(admin, 'Hoat dong')).status, 200);
    assert.equal((await req(operator, '/api/auth/me')).status, 401);
    const restored = await login(owner.username);
    for (const session of [restored, other]) {
      assert.equal((await req(session, '/dang-xuat', { body: { _csrf: session.token } })).status, 302);
    }
    assert.deepEqual(await snapshots(), before);
    console.log('PASS owner impact, concurrent locks, revocation, preservation and unlock');
  } finally {
    await db.query("DELETE FROM thanh_toan WHERE ma_dat_san='DS9876123'");
    await db.query("DELETE FROM dat_san WHERE ma_dat_san='DS9876123'");
  }
}

async function main() {
  const check = await db.query(
    "SELECT current_database() AS db, current_user AS role, current_setting('cluster_name') AS cluster"
  );
  assert.deepEqual(check.rows, [{ db: DB_NAME, role: DB_USER, cluster: DB_USER }]);

  const server = require('../../src/app').listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;

  try {
    const hash = await require('bcryptjs').hash(password, 10);
    await db.query('UPDATE tai_khoan SET mat_khau = $1', [hash]);

    // 1. Synthetic legacy plaintext account auto-upgrades to bcrypt on login
    const legacyPw = 'Legacy_' + randomBytes(6).toString('hex');
    const legacyUser = 'legacy_a5_' + randomBytes(3).toString('hex');
    await db.query(`
      INSERT INTO tai_khoan (ma_tai_khoan, ten_dang_nhap, mat_khau, vai_tro, trang_thai)
      VALUES ('TK_A5_LEG', $1, $2, 'Khach hang', 'Hoat dong')
    `, [legacyUser, legacyPw]);
    await db.query(`
      INSERT INTO khach_hang (ma_khach_hang, ho_va_ten, sdt, ma_tai_khoan)
      VALUES ('KH_A5_LEG', 'Legacy Synthetic', '0900000999', 'TK_A5_LEG')
    `);

    const legSession = await login(legacyUser, legacyPw);
    const { rows: [upgraded] } = await db.query(
      'SELECT mat_khau FROM tai_khoan WHERE ma_tai_khoan = $1',
      ['TK_A5_LEG']
    );
    assert(upgraded.mat_khau.startsWith('$2a$'), 'legacy plaintext password must upgrade to bcrypt $2a$ on login');
    assert.equal(await require('bcryptjs').compare(legacyPw, upgraded.mat_khau), true);

    // Subsequent login works using the upgraded bcrypt hash
    const legSession2 = await login(legacyUser, legacyPw);
    assert.equal((await req(legSession2, '/api/auth/me')).status, 200);
    const legLogout = await req(legSession, '/dang-xuat', { body: { _csrf: legSession.token } });
    assert.equal(legLogout.status, 302);
    console.log('PASS A5 legacy plaintext login upgrades safely to bcrypt $2a$ and stays valid');

    // 2. Direct DB lock (even without deleting web_session row) immediately blocks active session
    await db.query("UPDATE tai_khoan SET trang_thai = 'Bi khoa' WHERE ma_tai_khoan = 'TK_A5_LEG'");
    const lockedApi = await req(legSession2, '/api/auth/me');
    assert.equal(lockedApi.status, 403);
    assert.equal(lockedApi.json?.code, 'ACCOUNT_LOCKED');
    assert(lockedApi.setCookie && lockedApi.setCookie.includes('HttpOnly'));
    assert(lockedApi.setCookie.includes('SameSite=Lax'));
    assert(lockedApi.setCookie.includes('Path=/'));
    assert(/Expires=Thu, 01 Jan 1970|Max-Age=0/i.test(lockedApi.setCookie));
    const lockedSessGone = await db.query(
      "SELECT count(*)::int AS c FROM web_session WHERE sess->'user'->>'accountId' = 'TK_A5_LEG'"
    );
    assert.equal(lockedSessGone.rows[0].c, 0, 'direct DB lock must delete session row on next request');

    // Attempting fresh login while locked must fail with 403
    const lockedLogin = {};
    const lockCsrf = await getLoginCsrf(lockedLogin);
    const lockRes = await req(lockedLogin, '/dang-nhap', {
      body: { username: legacyUser, password: legacyPw, _csrf: lockCsrf },
    });
    assert.equal(lockRes.status, 403);

    // HTML locked redirect flow (fresh session locked after login)
    await db.query("UPDATE tai_khoan SET trang_thai = 'Hoat dong' WHERE ma_tai_khoan = 'TK_A5_LEG'");
    const legHtml = await login(legacyUser, legacyPw);
    await db.query("UPDATE tai_khoan SET trang_thai = 'Bi khoa' WHERE ma_tai_khoan = 'TK_A5_LEG'");
    const lockedHtml = await req(legHtml, '/tai-khoan', { headers: { accept: 'text/html' } });
    assert.equal(lockedHtml.status, 302);
    assert.equal(lockedHtml.headers.get('location'), '/dang-nhap?locked=1');
    const lockedPage = await req({}, '/dang-nhap?locked=1');
    assert(lockedPage.text.includes('Tài khoản đã bị khóa'));
    console.log('PASS A5 locked account invalidates active API/HTML sessions and blocks new login');

    // 3. Admin account lock revokes matching web_session rows
    const { rows: [{ admin_user }] } = await db.query(
      "SELECT ten_dang_nhap AS admin_user FROM tai_khoan WHERE vai_tro = 'Admin' AND trang_thai = 'Hoat dong' LIMIT 1"
    );
    const admin = await login(admin_user);
    await db.query("UPDATE tai_khoan SET trang_thai = 'Hoat dong' WHERE ma_tai_khoan = 'TK_A5_LEG'");
    const victim = await login(legacyUser, legacyPw);
    await checkOwnerLock(admin, admin_user);
    const victimSessBefore = await db.query(
      "SELECT count(*)::int AS c FROM web_session WHERE sess->'user'->>'accountId' = 'TK_A5_LEG'"
    );
    assert(victimSessBefore.rows[0].c >= 1);
    const lockByAdmin = await req(admin, '/api/admin/accounts/TK_A5_LEG/status', {
      body: { status: 'Bi khoa', _csrf: admin.token },
    });
    assert.equal(lockByAdmin.status, 200);
    const victimSessAfter = await db.query(
      "SELECT count(*)::int AS c FROM web_session WHERE sess->'user'->>'accountId' = 'TK_A5_LEG'"
    );
    assert.equal(victimSessAfter.rows[0].c, 0, 'admin lock must delete matching web_session rows');
    assert.equal((await req(victim, '/api/auth/me')).status, 401);
    console.log('PASS A5 admin lock revokes matching web_session rows immediately');

    // 4. Stale cached role cannot bypass requireRole after DB role change
    const { rows: [{ owner_user, owner_acc }] } = await db.query(`
      SELECT t.ten_dang_nhap AS owner_user, t.ma_tai_khoan AS owner_acc
      FROM chu_san cs JOIN tai_khoan t USING (ma_tai_khoan)
      WHERE t.trang_thai = 'Hoat dong' ORDER BY cs.ma_chu_san LIMIT 1
    `);
    const owner = await login(owner_user);
    assert.equal((await req(owner, '/api/owners/dashboard')).status, 200);
    await db.query("UPDATE tai_khoan SET vai_tro = 'Khach hang' WHERE ma_tai_khoan = $1", [owner_acc]);
    try {
      const demoted = await req(owner, '/api/owners/dashboard');
      assert.equal(demoted.status, 403);
      assert.equal(demoted.json?.code, 'FORBIDDEN');
      const meAfterDemote = await req(owner, '/api/auth/me');
      assert.equal(meAfterDemote.status, 200);
      assert.equal(meAfterDemote.json?.data?.role, 'Khach hang');
    } finally {
      await db.query("UPDATE tai_khoan SET vai_tro = 'Chu san' WHERE ma_tai_khoan = $1", [owner_acc]);
    }
    console.log('PASS A5 role downgrade in DB takes effect immediately on next request');

    // 4b. Deleted account invalidates active session cleanly
    await db.query("UPDATE tai_khoan SET trang_thai = 'Hoat dong' WHERE ma_tai_khoan = 'TK_A5_LEG'");
    await checkCustomerUpdates(legacyUser, legacyPw);
    await db.query("UPDATE tai_khoan SET trang_thai = 'Hoat dong', mat_khau = $1 WHERE ma_tai_khoan = 'TK_A5_LEG'",
      [await require('bcryptjs').hash(legacyPw, 10)]);
    const delSession = await login(legacyUser, legacyPw);
    const delCookie = delSession.cookie;
    await db.query("DELETE FROM khach_hang WHERE ma_khach_hang = 'KH_A5_LEG'");
    await db.query("DELETE FROM tai_khoan WHERE ma_tai_khoan = 'TK_A5_LEG'");
    const deletedApi = await req({ cookie: delCookie }, '/api/auth/me');
    assert.equal(deletedApi.status, 401);
    assert.equal(deletedApi.json?.code, 'UNAUTHORIZED');
    assert(deletedApi.setCookie && /Expires=Thu, 01 Jan 1970|Max-Age=0/i.test(deletedApi.setCookie));
    const expiredPage = await req({}, '/dang-nhap?sessionExpired=1');
    assert(expiredPage.text.includes('Phiên đăng nhập không còn hợp lệ'));
    console.log('PASS A5 deleted account invalidates active session cleanly');

    // 5. Logout destroys session, clears/expires cookie, and replay returns 401
    const adminCookie = admin.cookie;
    const logoutRes = await req(admin, '/dang-xuat', { body: { _csrf: admin.token } });
    assert.equal(logoutRes.status, 302);
    assert.equal(logoutRes.headers.get('location'), '/dang-nhap?loggedOut=1');
    assert(logoutRes.setCookie && logoutRes.setCookie.includes('HttpOnly'));
    assert(logoutRes.setCookie.includes('SameSite=Lax'));
    assert(logoutRes.setCookie.includes('Path=/'));
    assert(/Expires=Thu, 01 Jan 1970|Max-Age=0/i.test(logoutRes.setCookie));
    assert.equal((await req({ cookie: adminCookie }, '/api/auth/me')).status, 401);
    const adminSessAfter = await db.query(
      "SELECT count(*)::int AS c FROM web_session WHERE sess->'user'->>'username' = $1",
      [admin_user]
    );
    assert.equal(adminSessAfter.rows[0].c, 0, 'logout must delete session row');
    const loggedOutPage = await req({}, '/dang-nhap?loggedOut=1');
    assert(loggedOutPage.text.includes('Bạn đã đăng xuất'));
    console.log('PASS A5 logout destroys session, expires cookie, and blocks replay');

    // 5b. Concurrent login and admin lock never leaves a locked session valid
    const raceUser = 'race_lock_' + randomBytes(3).toString('hex');
    await db.query(`
      INSERT INTO tai_khoan (ma_tai_khoan, ten_dang_nhap, mat_khau, vai_tro, trang_thai)
      VALUES ('TK_A5_RACE', $1, $2, 'Khach hang', 'Hoat dong')
    `, [raceUser, hash]);
    await db.query(`
      INSERT INTO khach_hang (ma_khach_hang, ho_va_ten, sdt, ma_tai_khoan)
      VALUES ('KH_A5_RACE', 'Race Lock User', '0900000888', 'TK_A5_RACE')
    `);
    try {
      const admin2 = await login(admin_user);
      const raceSession = {};
      const raceCsrf = await getLoginCsrf(raceSession);
      const [loginRace, lockRace] = await Promise.all([
        req(raceSession, '/dang-nhap', { body: { username: raceUser, password, _csrf: raceCsrf } }),
        req(admin2, '/api/admin/accounts/TK_A5_RACE/status', { body: { status: 'Bi khoa', _csrf: admin2.token } }),
      ]);
      assert.equal(lockRace.status, 200);
      assert([302, 403].includes(loginRace.status));
      if (loginRace.status === 302 && loginRace.headers.get('location') === '/tai-khoan') {
        const afterRace = await req(raceSession, '/api/auth/me');
        assert([401, 403].includes(afterRace.status), 'locked account session must never remain authorized');
      }
      await req(admin2, '/dang-xuat', { body: { _csrf: admin2.token } });
      console.log('PASS A5 concurrent login vs admin lock never leaves an active locked session');
    } finally {
      await db.query("DELETE FROM web_session WHERE sess->'user'->>'accountId' = 'TK_A5_RACE'").catch(() => {});
      await db.query("DELETE FROM khach_hang WHERE ma_khach_hang = 'KH_A5_RACE'").catch(() => {});
      await db.query("DELETE FROM tai_khoan WHERE ma_tai_khoan = 'TK_A5_RACE'").catch(() => {});
    }

    // 6. Malformed JSON returns safe generic 400 INVALID_JSON (Batch 04A live check)
    const badJson = await fetch(origin + '/api/bookings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{invalid-json',
    });
    const badJsonBody = await badJson.json();
    assert.equal(badJson.status, 400);
    assert.deepEqual(badJsonBody, {
      success: false,
      message: 'Dữ liệu JSON gửi lên không hợp lệ.',
      code: 'INVALID_JSON',
    });
    console.log('PASS A4/A5 live malformed JSON returns 400 INVALID_JSON without parser details');
  } finally {
    // Cleanup synthetic account so downstream tests see baseline state
    await db.query("DELETE FROM web_session WHERE sess->'user'->>'accountId' = 'TK_A5_LEG'").catch(() => {});
    await db.query("DELETE FROM khach_hang WHERE ma_khach_hang = 'KH_A5_LEG'").catch(() => {});
    await db.query("DELETE FROM tai_khoan WHERE ma_tai_khoan = 'TK_A5_LEG'").catch(() => {});
    server.close();
    await db.close();
  }
}

main().catch((error) => {
  console.error('FAIL A5:', error);
  process.exitCode = 1;
});
