const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { Pool } = require('pg');

const { DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME } = process.env;
assert.equal(DB_HOST, '127.0.0.1');
assert.match(DB_USER, /^fb_[0-9a-f]{24}$/);
assert.equal(DB_NAME, `${DB_USER}_app`);
assert(path.basename(process.cwd()).startsWith(DB_USER));

function makePool(database) {
  return new Pool({
    host: DB_HOST,
    port: Number(DB_PORT),
    user: DB_USER,
    password: DB_PASSWORD,
    database,
    max: 16,
  });
}

async function assertTarget(pool, expectedDb) {
  const { rows: [info] } = await pool.query(
    "SELECT current_database() AS db, current_user AS role, current_setting('cluster_name') AS cluster"
  );
  assert.deepEqual(info, { db: expectedDb, role: DB_USER, cluster: DB_USER });
}

async function waitForBlocker(pool, holderPid, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { rows } = await pool.query(`
      SELECT pid, wait_event_type, wait_event
      FROM pg_stat_activity
      WHERE wait_event_type = 'Lock'
        AND $1 = ANY(pg_blocking_pids(pid))
    `, [holderPid]);
    if (rows.length > 0) return rows[0];
    await new Promise((r) => setTimeout(r, 25));
  }
  return null;
}

async function findFreeSlots(pool, count = 6, dayOffset = 5) {
  const { rows } = await pool.query(`
    SELECT sb.ma_san AS pitch,
           ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + $1::int)::text AS day,
           kg.ma_khung_gio AS slot
    FROM san_bong sb
    CROSS JOIN khung_gio kg
    WHERE sb.trang_thai = 'Hoat dong'
      AND NOT EXISTS (
        SELECT 1 FROM dat_san d
        WHERE d.ma_san = sb.ma_san
          AND d.ma_khung_gio = kg.ma_khung_gio
          AND d.ngay_dat = (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + $1::int
      )
    ORDER BY sb.ma_san, kg.ma_khung_gio
    LIMIT $2
  `, [dayOffset, count]);
  assert.equal(rows.length, count, `expected ${count} free slots`);
  return rows.map((r) => ({ pitchId: r.pitch, date: r.day, slotId: r.slot }));
}

async function testMigration(migDb) {
  const pool = makePool(migDb);
  try {
    await assertTarget(pool, migDb);
    const migrationSql = fs.readFileSync('database/migrations/003_active_booking_unique_index.sql', 'utf8');
    const [dupSlot, nullSlot] = await findFreeSlots(pool, 2, 12);

    // Simulate pre-Phase-03 DB without uq_dat_san_active_slot
    await pool.query('DROP INDEX IF EXISTS uq_dat_san_active_slot');

    // Insert conflicting active bookings (bypassing trigger temporarily)
    await pool.query('ALTER TABLE dat_san DISABLE TRIGGER tg_kiem_tra_trung_lich');
    try {
      await pool.query(`
        INSERT INTO dat_san (ma_dat_san, ngay_dat, trang_thai_dat, ma_san, ma_khach_hang, ma_khung_gio)
        VALUES
          ('DS_DUP_A', $1, 'Cho xac nhan', $2, 'KH01', $3),
          ('DS_DUP_B', $1, 'Da xac nhan', $2, 'KH02', $3)
      `, [dupSlot.date, dupSlot.pitchId, dupSlot.slotId]);
    } finally {
      await pool.query('ALTER TABLE dat_san ENABLE TRIGGER tg_kiem_tra_trung_lich');
    }

    // Migration must fail safely, report conflicting IDs, never delete/modify rows, and leave no index
    await assert.rejects(
      pool.query(migrationSql),
      (e) => e.code === '23505'
        && e.message.includes('DS_DUP_A')
        && e.message.includes('DS_DUP_B')
    );
    const intact = await pool.query(`
      SELECT ma_dat_san, trang_thai_dat FROM dat_san
      WHERE ma_dat_san IN ('DS_DUP_A', 'DS_DUP_B')
      ORDER BY ma_dat_san
    `);
    assert.deepEqual(intact.rows, [
      { ma_dat_san: 'DS_DUP_A', trang_thai_dat: 'Cho xac nhan' },
      { ma_dat_san: 'DS_DUP_B', trang_thai_dat: 'Da xac nhan' },
    ]);
    const idxAfterFail = await pool.query("SELECT to_regclass('public.uq_dat_san_active_slot') AS idx");
    assert.equal(idxAfterFail.rows[0].idx, null, 'failed migration must not leave partial index');
    console.log('PASS A3 migration rejects duplicate active bookings safely without modifying rows');

    // Clean up duplicate fixture rows, test mismatched existing index rejection
    await pool.query("DELETE FROM thanh_toan WHERE ma_dat_san IN ('DS_DUP_A', 'DS_DUP_B')");
    await pool.query("DELETE FROM dat_san WHERE ma_dat_san IN ('DS_DUP_A', 'DS_DUP_B')");

    // Verify NULL status duplicates are also caught by IS DISTINCT FROM 'Da huy' preflight
    await pool.query('ALTER TABLE dat_san DISABLE TRIGGER tg_kiem_tra_trung_lich');
    try {
      await pool.query(`
        INSERT INTO dat_san (ma_dat_san, ngay_dat, trang_thai_dat, ma_san, ma_khach_hang, ma_khung_gio)
        VALUES
          ('DS_NULL_A', $1, NULL, $2, 'KH01', $3),
          ('DS_NULL_B', $1, NULL, $2, 'KH02', $3)
      `, [nullSlot.date, nullSlot.pitchId, nullSlot.slotId]);
    } finally {
      await pool.query('ALTER TABLE dat_san ENABLE TRIGGER tg_kiem_tra_trung_lich');
    }
    await assert.rejects(
      pool.query(migrationSql),
      (e) => e.code === '23505'
        && e.message.includes('DS_NULL_A')
        && e.message.includes('DS_NULL_B')
    );
    const nullIntact = await pool.query(`
      SELECT ma_dat_san, trang_thai_dat FROM dat_san
      WHERE ma_dat_san IN ('DS_NULL_A', 'DS_NULL_B')
      ORDER BY ma_dat_san
    `);
    assert.deepEqual(nullIntact.rows, [
      { ma_dat_san: 'DS_NULL_A', trang_thai_dat: null },
      { ma_dat_san: 'DS_NULL_B', trang_thai_dat: null },
    ]);
    await pool.query("DELETE FROM thanh_toan WHERE ma_dat_san IN ('DS_NULL_A', 'DS_NULL_B')");
    await pool.query("DELETE FROM dat_san WHERE ma_dat_san IN ('DS_NULL_A', 'DS_NULL_B')");
    console.log('PASS A3 migration rejects duplicate NULL-status booking rows safely without modifying rows');

    // Mismatched existing index (wrong predicate <> instead of IS DISTINCT FROM)
    await pool.query(`
      CREATE UNIQUE INDEX uq_dat_san_active_slot
      ON dat_san (ma_san, ngay_dat, ma_khung_gio)
      WHERE trang_thai_dat <> 'Da huy'
    `);
    await assert.rejects(
      pool.query(migrationSql),
      (e) => e.code === '55000' && e.message.includes('does not match expected definition')
    );
    await pool.query('DROP INDEX uq_dat_san_active_slot');

    // Weakened predicate (extra AND condition) must also be rejected
    await pool.query(`
      CREATE UNIQUE INDEX uq_dat_san_active_slot
      ON dat_san (ma_san, ngay_dat, ma_khung_gio)
      WHERE trang_thai_dat IS DISTINCT FROM 'Da huy' AND ngay_dat >= DATE '2026-01-01'
    `);
    await assert.rejects(
      pool.query(migrationSql),
      (e) => e.code === '55000' && e.message.includes('does not match expected definition')
    );
    await pool.query('DROP INDEX uq_dat_san_active_slot');
    console.log('PASS A3 migration rejects mismatched and weakened existing index definitions');

    // Real forward migration succeeds and is idempotent
    await pool.query(migrationSql);
    await pool.query(migrationSql);
    const idxCheck = await pool.query(`
      SELECT am.amname,
             i.indisunique,
             i.indisvalid,
             i.indisready,
             i.indnkeyatts,
             i.indnatts,
             ARRAY[
               pg_get_indexdef(c.oid, 1, false),
               pg_get_indexdef(c.oid, 2, false),
               pg_get_indexdef(c.oid, 3, false)
             ] AS key_cols,
             pg_get_expr(i.indpred, i.indrelid) AS pred
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_am am ON am.oid = c.relam
      JOIN pg_index i ON i.indexrelid = c.oid
      WHERE n.nspname = current_schema() AND c.relname = 'uq_dat_san_active_slot'
    `);
    assert.deepEqual(idxCheck.rows, [{
      amname: 'btree',
      indisunique: true,
      indisvalid: true,
      indisready: true,
      indnkeyatts: 3,
      indnatts: 3,
      key_cols: ['ma_san', 'ngay_dat', 'ma_khung_gio'],
      pred: "((trang_thai_dat)::text IS DISTINCT FROM 'Da huy'::text)",
    }]);
    console.log('PASS A3 migration creates valid uq_dat_san_active_slot and is idempotent');
  } finally {
    await pool.end();
  }
}

async function testSqlRaces(migDb) {
  const pool = makePool(migDb);
  try {
    await assertTarget(pool, migDb);
    const [slotFn, slotRaw, slotRollback, slotReactivate, slotUnrel1, slotUnrel2, slotCancelRebook, slotSvcRb] =
      await findFreeSlots(pool, 8, 15);

    // Race 1: fn_dat_san_bong commit path — loser waits, then fails with uq_dat_san_active_slot
    {
      const cA = await pool.connect();
      const cB = await pool.connect();
      try {
        await cA.query('BEGIN');
        await cA.query("SET LOCAL lock_timeout = '5s'");
        await cA.query("SET LOCAL statement_timeout = '10s'");
        const { rows: [{ pid: pidA }] } = await cA.query('SELECT pg_backend_pid() AS pid');
        const { rows: [rA] } = await cA.query(
          "SELECT fn_dat_san_bong('DS_RACE_FN_A', 'KH01', $1, $2, $3) AS result",
          [slotFn.pitchId, slotFn.slotId, slotFn.date]
        );
        assert.equal(rA.result, 'Dat san thanh cong');

        await cB.query('BEGIN');
        await cB.query("SET LOCAL lock_timeout = '5s'");
        await cB.query("SET LOCAL statement_timeout = '10s'");
        const pB = cB.query(
          "SELECT fn_dat_san_bong('DS_RACE_FN_B', 'KH02', $1, $2, $3) AS result",
          [slotFn.pitchId, slotFn.slotId, slotFn.date]
        );
        pB.catch(() => {});
        const wait = await waitForBlocker(pool, pidA);
        assert(wait, 'transaction B must block waiting on transaction A');
        await cA.query('COMMIT');
        await assert.rejects(
          pB,
          (e) => e.code === '23505' && e.constraint === 'uq_dat_san_active_slot'
        );
        await cB.query('ROLLBACK');
      } finally {
        await cA.query('ROLLBACK').catch(() => {});
        await cB.query('ROLLBACK').catch(() => {});
        cA.release();
        cB.release();
      }
      const { rows: [counts] } = await pool.query(`
        SELECT
          (SELECT count(*)::int FROM dat_san WHERE ma_san = $1 AND ma_khung_gio = $2 AND ngay_dat = $3 AND trang_thai_dat IS DISTINCT FROM 'Da huy') AS bookings,
          (SELECT count(*)::int FROM thanh_toan WHERE ma_dat_san IN ('DS_RACE_FN_A', 'DS_RACE_FN_B')) AS invoices
      `, [slotFn.pitchId, slotFn.slotId, slotFn.date]);
      assert.deepEqual(counts, { bookings: 1, invoices: 1 });
      console.log('PASS A3 SQL race (fn_dat_san_bong): winner commits, loser fails 23505 uq_dat_san_active_slot, 1 booking + 1 invoice');
    }

    // Race 2: raw INSERT commit path (bypassing fn_dat_san_bong completely)
    {
      const cA = await pool.connect();
      const cB = await pool.connect();
      try {
        await cA.query('BEGIN');
        await cA.query("SET LOCAL lock_timeout = '5s'");
        const { rows: [{ pid: pidA }] } = await cA.query('SELECT pg_backend_pid() AS pid');
        await cA.query(`
          INSERT INTO dat_san (ma_dat_san, ngay_dat, trang_thai_dat, ma_san, ma_khach_hang, ma_khung_gio)
          VALUES ('DS_RACE_RAW_A', $1, 'Cho xac nhan', $2, 'KH01', $3)
        `, [slotRaw.date, slotRaw.pitchId, slotRaw.slotId]);

        await cB.query('BEGIN');
        await cB.query("SET LOCAL lock_timeout = '5s'");
        const pB = cB.query(`
          INSERT INTO dat_san (ma_dat_san, ngay_dat, trang_thai_dat, ma_san, ma_khach_hang, ma_khung_gio)
          VALUES ('DS_RACE_RAW_B', $1, 'Cho xac nhan', $2, 'KH02', $3)
        `, [slotRaw.date, slotRaw.pitchId, slotRaw.slotId]);
        pB.catch(() => {});
        const wait = await waitForBlocker(pool, pidA);
        assert(wait, 'raw INSERT B must block waiting on raw INSERT A');
        await cA.query('COMMIT');
        await assert.rejects(
          pB,
          (e) => e.code === '23505' && e.constraint === 'uq_dat_san_active_slot'
        );
        await cB.query('ROLLBACK');
      } finally {
        await cA.query('ROLLBACK').catch(() => {});
        await cB.query('ROLLBACK').catch(() => {});
        cA.release();
        cB.release();
      }
      const { rows: [counts] } = await pool.query(`
        SELECT
          (SELECT count(*)::int FROM dat_san WHERE ma_san = $1 AND ma_khung_gio = $2 AND ngay_dat = $3 AND trang_thai_dat IS DISTINCT FROM 'Da huy') AS bookings,
          (SELECT count(*)::int FROM thanh_toan WHERE ma_dat_san IN ('DS_RACE_RAW_A', 'DS_RACE_RAW_B')) AS invoices
      `, [slotRaw.pitchId, slotRaw.slotId, slotRaw.date]);
      assert.deepEqual(counts, { bookings: 1, invoices: 1 });
      console.log('PASS A3 SQL race (raw INSERT): winner commits, loser fails 23505 uq_dat_san_active_slot, 1 booking + 1 invoice');
    }

    // Race 3: winner rolls back -> waiting loser succeeds with 1 booking + 1 invoice
    {
      const cA = await pool.connect();
      const cB = await pool.connect();
      try {
        await cA.query('BEGIN');
        await cA.query("SET LOCAL lock_timeout = '5s'");
        const { rows: [{ pid: pidA }] } = await cA.query('SELECT pg_backend_pid() AS pid');
        await cA.query(
          "SELECT fn_dat_san_bong('DS_RACE_RB_A', 'KH01', $1, $2, $3)",
          [slotRollback.pitchId, slotRollback.slotId, slotRollback.date]
        );
        await cB.query('BEGIN');
        await cB.query("SET LOCAL lock_timeout = '5s'");
        const pB = cB.query(
          "SELECT fn_dat_san_bong('DS_RACE_RB_B', 'KH02', $1, $2, $3) AS result",
          [slotRollback.pitchId, slotRollback.slotId, slotRollback.date]
        );
        pB.catch(() => {});
        assert(await waitForBlocker(pool, pidA));
        await cA.query('ROLLBACK');
        const { rows: [rB] } = await pB;
        assert.equal(rB.result, 'Dat san thanh cong');
        await cB.query('COMMIT');
      } finally {
        await cA.query('ROLLBACK').catch(() => {});
        await cB.query('ROLLBACK').catch(() => {});
        cA.release();
        cB.release();
      }
      const { rows } = await pool.query(`
        SELECT ma_dat_san FROM dat_san
        WHERE ma_dat_san IN ('DS_RACE_RB_A', 'DS_RACE_RB_B')
      `);
      assert.deepEqual(rows, [{ ma_dat_san: 'DS_RACE_RB_B' }]);
      const inv = await pool.query("SELECT ma_dat_san FROM thanh_toan WHERE ma_dat_san IN ('DS_RACE_RB_A', 'DS_RACE_RB_B')");
      assert.deepEqual(inv.rows, [{ ma_dat_san: 'DS_RACE_RB_B' }]);
      console.log('PASS A3 SQL race (rollback path): loser succeeds cleanly with zero orphans from A');
    }

    // Race 4: reactivating a cancelled booking conflicts with active booking
    {
      await pool.query("SELECT fn_dat_san_bong('DS_REACT_1', 'KH01', $1, $2, $3)",
        [slotReactivate.pitchId, slotReactivate.slotId, slotReactivate.date]);
      await pool.query("SELECT fn_huy_don_dat_san('DS_REACT_1')");
      await pool.query("SELECT fn_dat_san_bong('DS_REACT_2', 'KH02', $1, $2, $3)",
        [slotReactivate.pitchId, slotReactivate.slotId, slotReactivate.date]);
      const c = await pool.connect();
      try {
        await c.query('ALTER TABLE dat_san DISABLE TRIGGER tg_kiem_tra_trung_lich');
        await assert.rejects(
          c.query("UPDATE dat_san SET trang_thai_dat = 'Cho xac nhan' WHERE ma_dat_san = 'DS_REACT_1'"),
          (e) => e.code === '23505' && e.constraint === 'uq_dat_san_active_slot'
        );
      } finally {
        await c.query('ALTER TABLE dat_san ENABLE TRIGGER tg_kiem_tra_trung_lich');
        c.release();
      }
      console.log('PASS A3 reactivating cancelled booking blocked by uq_dat_san_active_slot');
    }

    // Race 5: unrelated slots succeed concurrently
    {
      const [r1, r2] = await Promise.all([
        pool.query("SELECT fn_dat_san_bong('DS_UNREL_1', 'KH01', $1, $2, $3) AS result",
          [slotUnrel1.pitchId, slotUnrel1.slotId, slotUnrel1.date]),
        pool.query("SELECT fn_dat_san_bong('DS_UNREL_2', 'KH02', $1, $2, $3) AS result",
          [slotUnrel2.pitchId, slotUnrel2.slotId, slotUnrel2.date]),
      ]);
      assert.equal(r1.rows[0].result, 'Dat san thanh cong');
      assert.equal(r2.rows[0].result, 'Dat san thanh cong');
      console.log('PASS A3 unrelated slots booked concurrently');
    }

    // Race 6: cancel followed by rebook preserves cancelled history and creates active booking
    {
      await pool.query("SELECT fn_dat_san_bong('DS_CR_1', 'KH01', $1, $2, $3)",
        [slotCancelRebook.pitchId, slotCancelRebook.slotId, slotCancelRebook.date]);
      await pool.query("SELECT fn_huy_don_dat_san('DS_CR_1')");
      await pool.query("SELECT fn_dat_san_bong('DS_CR_2', 'KH02', $1, $2, $3)",
        [slotCancelRebook.pitchId, slotCancelRebook.slotId, slotCancelRebook.date]);
      const { rows } = await pool.query(`
        SELECT ma_dat_san, trang_thai_dat FROM dat_san
        WHERE ma_dat_san IN ('DS_CR_1', 'DS_CR_2') ORDER BY ma_dat_san
      `);
      assert.deepEqual(rows, [
        { ma_dat_san: 'DS_CR_1', trang_thai_dat: 'Da huy' },
        { ma_dat_san: 'DS_CR_2', trang_thai_dat: 'Cho xac nhan' },
      ]);
      console.log('PASS A3 cancel + rebook preserves history and enforces single active row');
    }

    // Race 7: rollback after invoice + service creation leaves zero orphans
    {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query("SELECT fn_dat_san_bong('DS_SVC_RB', 'KH01', $1, $2, $3)",
          [slotSvcRb.pitchId, slotSvcRb.slotId, slotSvcRb.date]);
        await c.query("SELECT fn_xac_nhan_don_dat_san('DS_SVC_RB')");
        await c.query("SELECT fn_them_dich_vu_cho_don('DS_SVC_RB', 'DV01', 2)");
        await c.query('ROLLBACK');
      } finally {
        c.release();
      }
      const { rows: [left] } = await pool.query(`
        SELECT
          (SELECT count(*)::int FROM dat_san WHERE ma_dat_san = 'DS_SVC_RB') AS b,
          (SELECT count(*)::int FROM thanh_toan WHERE ma_dat_san = 'DS_SVC_RB') AS t,
          (SELECT count(*)::int FROM chi_tiet_dich_vu WHERE ma_dat_san = 'DS_SVC_RB') AS s
      `);
      assert.deepEqual(left, { b: 0, t: 0, s: 0 });
      console.log('PASS A3 rollback leaves zero orphaned invoices or service records');
    }
  } finally {
    await pool.end();
  }
}

async function testHttpRaces() {
  assert(!fs.existsSync('.env'), 'regression must never load local .env');
  const db = require('../../src/config/database');
  const password = randomBytes(18).toString('hex');
  const hash = await require('bcryptjs').hash(password, 10);
  await db.query('UPDATE tai_khoan SET mat_khau = $1', [hash]);

  const { rows: [fixture] } = await db.query(`
    SELECT o.ten_dang_nhap AS owner,
      (SELECT array_agg(t.ten_dang_nhap ORDER BY k.ma_khach_hang)
       FROM khach_hang k JOIN tai_khoan t USING (ma_tai_khoan)
       WHERE t.trang_thai = 'Hoat dong') AS customers
    FROM san_bong sb
    JOIN chu_san cs USING (ma_chu_san)
    JOIN tai_khoan o ON o.ma_tai_khoan = cs.ma_tai_khoan
    WHERE sb.trang_thai = 'Hoat dong' AND o.trang_thai = 'Hoat dong'
    ORDER BY sb.ma_san LIMIT 1
  `);

  const server = require('../../src/app').listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;

  async function rawReq(session, route, body) {
    const res = await fetch(origin + route, {
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
      headers: { cookie: session.cookie || '', 'content-type': 'application/json' },
      method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
    });
    const cookie = res.headers.get('set-cookie');
    if (cookie) session.cookie = cookie.split(';')[0];
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, text, json };
  }

  async function login(username) {
    const s = {};
    const page = await rawReq(s, '/dang-nhap');
    assert.equal(page.status, 200);
    const csrf = page.text.match(/name="_csrf" value="([^"]+)"/)[1];
    const loginRes = await rawReq(s, '/dang-nhap', { username, password, _csrf: csrf });
    assert.equal(loginRes.status, 302);
    const csrfRes = await rawReq(s, '/api/auth/csrf');
    assert.equal(csrfRes.status, 200);
    s.token = csrfRes.json.data.csrfToken;
    return s;
  }

  const post = (s, url, body = {}) => rawReq(s, url, { ...body, _csrf: s.token });

  try {
    const c1 = await login(fixture.customers[0]);
    const c2 = await login(fixture.customers[1]);
    const owner = await login(fixture.owner);

    const [slotHttpRace, slotHttpUnrel1, slotHttpUnrel2, slotConfirmCancel, slotPayCancel, slotPayPay] =
      await findFreeSlots(db.pool, 6, 20);

    // HTTP Race A: concurrent booking for the same slot -> exactly [201, 409]
    const [b1, b2] = await Promise.all([
      post(c1, '/api/bookings', slotHttpRace),
      post(c2, '/api/bookings', slotHttpRace),
    ]);
    const statusesA = [b1.status, b2.status].sort((a, b) => a - b);
    assert.deepEqual(statusesA, [201, 409]);
    const loserA = b1.status === 409 ? b1 : b2;
    assert.equal(loserA.json?.success, false);
    assert.equal(loserA.json?.code, 'TIME_SLOT_UNAVAILABLE');
    assert(typeof loserA.json?.message === 'string' && loserA.json.message.length > 0);
    const { rows: [cntA] } = await db.query(`
      SELECT count(*)::int AS active_bookings,
             count(tt.ma_thanh_toan)::int AS invoices
      FROM dat_san ds
      LEFT JOIN thanh_toan tt ON tt.ma_dat_san = ds.ma_dat_san
      WHERE ds.ma_san = $1 AND ds.ma_khung_gio = $2 AND ds.ngay_dat = $3
        AND ds.trang_thai_dat IS DISTINCT FROM 'Da huy'
    `, [slotHttpRace.pitchId, slotHttpRace.slotId, slotHttpRace.date]);
    assert.deepEqual(cntA, { active_bookings: 1, invoices: 1 });
    console.log('PASS A3 HTTP race (same slot): [201, 409 TIME_SLOT_UNAVAILABLE], 1 active booking + 1 invoice');

    // HTTP Race B: concurrent booking for unrelated slots -> [201, 201]
    const [u1, u2] = await Promise.all([
      post(c1, '/api/bookings', slotHttpUnrel1),
      post(c2, '/api/bookings', slotHttpUnrel2),
    ]);
    assert.deepEqual([u1.status, u2.status], [201, 201]);
    console.log('PASS A3 HTTP race (unrelated slots): [201, 201]');

    // HTTP Race C: owner confirm vs customer cancel on pending booking
    const ccBooking = (await post(c1, '/api/bookings', slotConfirmCancel)).json.data.ma_dat_san;
    const [ccConfirm, ccCancel] = await Promise.all([
      post(owner, `/api/owners/bookings/${ccBooking}/confirm`),
      post(c1, `/api/bookings/${ccBooking}/cancel`),
    ]);
    assert([200, 409].includes(ccConfirm.status), `unexpected confirm status ${ccConfirm.status}`);
    assert([200].includes(ccCancel.status), `unexpected cancel status ${ccCancel.status}`);
    const { rows: [ccRow] } = await db.query(`
      SELECT ds.trang_thai_dat, tt.trang_thai_thanh_toan
      FROM dat_san ds JOIN thanh_toan tt USING (ma_dat_san)
      WHERE ds.ma_dat_san = $1
    `, [ccBooking]);
    assert.deepEqual(ccRow, { trang_thai_dat: 'Da huy', trang_thai_thanh_toan: 'Chua thanh toan' });
    console.log(`PASS A3 HTTP race (confirm vs cancel): confirm=${ccConfirm.status}, cancel=${ccCancel.status}, final=Da huy/Chua thanh toan`);

    // HTTP Race D: customer pay vs customer cancel on confirmed booking
    const pcBooking = (await post(c1, '/api/bookings', slotPayCancel)).json.data.ma_dat_san;
    assert.equal((await post(owner, `/api/owners/bookings/${pcBooking}/confirm`)).status, 200);
    const [pcPay, pcCancel] = await Promise.all([
      post(c1, `/api/payments/${pcBooking}/pay`),
      post(c1, `/api/bookings/${pcBooking}/cancel`),
    ]);
    assert.deepEqual([pcPay.status, pcCancel.status].sort((a, b) => a - b), [200, 409]);
    const { rows: [pcRow] } = await db.query(`
      SELECT ds.trang_thai_dat, tt.trang_thai_thanh_toan
      FROM dat_san ds JOIN thanh_toan tt USING (ma_dat_san)
      WHERE ds.ma_dat_san = $1
    `, [pcBooking]);
    const validPaid = pcRow.trang_thai_dat === 'Da xac nhan' && pcRow.trang_thai_thanh_toan === 'Da thanh toan';
    const validCancelled = pcRow.trang_thai_dat === 'Da huy' && pcRow.trang_thai_thanh_toan === 'Chua thanh toan';
    assert(
      pcPay.status === 200 ? validPaid : validCancelled,
      `pay/cancel outcome mismatch: pay=${pcPay.status}, cancel=${pcCancel.status}, row=${JSON.stringify(pcRow)}`
    );
    console.log(`PASS A3 HTTP race (pay vs cancel): pay=${pcPay.status}, cancel=${pcCancel.status}, final=${pcRow.trang_thai_dat}/${pcRow.trang_thai_thanh_toan}`);

    // HTTP Race E: concurrent repeat payment -> exactly [200, 409]
    const ppBooking = (await post(c1, '/api/bookings', slotPayPay)).json.data.ma_dat_san;
    assert.equal((await post(owner, `/api/owners/bookings/${ppBooking}/confirm`)).status, 200);
    const [pp1, pp2] = await Promise.all([
      post(c1, `/api/payments/${ppBooking}/pay`),
      post(c1, `/api/payments/${ppBooking}/pay`),
    ]);
    assert.deepEqual([pp1.status, pp2.status].sort((a, b) => a - b), [200, 409]);
    const ppLoser = pp1.status === 409 ? pp1 : pp2;
    assert.equal(ppLoser.json?.success, false);
    assert.equal(ppLoser.json?.code, 'INVOICE_ALREADY_PAID');
    assert(typeof ppLoser.json?.message === 'string' && ppLoser.json.message.length > 0);
    const { rows: [ppRow] } = await db.query(`
      SELECT trang_thai_thanh_toan FROM thanh_toan WHERE ma_dat_san = $1
    `, [ppBooking]);
    assert.equal(ppRow.trang_thai_thanh_toan, 'Da thanh toan');
    console.log('PASS A3 HTTP race (repeat payment): [200, 409 INVOICE_ALREADY_PAID]');
  } finally {
    server.close();
    await db.close();
  }
}

async function main() {
  const migDb = `${DB_USER}_mig`;
  await testMigration(migDb);
  await testSqlRaces(migDb);
  await testHttpRaces();
}

main().catch((error) => {
  console.error('FAIL A3:', error);
  process.exitCode = 1;
});
