const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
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

async function testBoundariesAndSync(migDb) {
  const pool = makePool(migDb);
  try {
    await assertTarget(pool, migDb);
    const migrationSql = fs.readFileSync('database/migrations/002_customer_id_sequence.sql', 'utf8');
    const pwHash = '$2a$12$' + 'a'.repeat(53);

    // Prepare pre-migration state with existing KH97 and orphaned TK_KH97 check
    await pool.query('DROP FUNCTION IF EXISTS fn_sync_khach_hang_seq()');
    await pool.query('DROP SEQUENCE IF EXISTS seq_khach_hang_id');
    await pool.query(`
      INSERT INTO tai_khoan (ma_tai_khoan, ten_dang_nhap, mat_khau, vai_tro, trang_thai)
      VALUES ('TK_KH97', 'pre_mig_97', $1, 'Khach hang', 'Hoat dong')
    `, [pwHash]);
    await pool.query(`
      INSERT INTO khach_hang (ma_khach_hang, ho_va_ten, sdt, ma_tai_khoan)
      VALUES ('KH97', 'Pre Mig 97', '0900000097', 'TK_KH97')
    `);

    // Out-of-range numeric suffix (16 digits for KH exceeds TK_KH VARCHAR(20) max 15 digits)
    // must fail migration cleanly without creating seq or leaving partial state.
    await pool.query(`
      INSERT INTO tai_khoan (ma_tai_khoan, ten_dang_nhap, mat_khau, vai_tro, trang_thai)
      VALUES ('TK_OVERFLOW_TEST', 'overflow_test', $1, 'Khach hang', 'Bi khoa')
    `, [pwHash]);
    await pool.query(`
      INSERT INTO khach_hang (ma_khach_hang, ho_va_ten, sdt, ma_tai_khoan)
      VALUES ('KH1000000000000000', 'Overflow Customer', '0900000098', 'TK_OVERFLOW_TEST')
    `);
    await assert.rejects(
      pool.query(migrationSql),
      (e) => e.code === '22003' && e.message.includes('exceeds VARCHAR(20) limit')
    );
    const seqAfterFail = await pool.query("SELECT to_regclass('public.seq_khach_hang_id') AS seq, to_regprocedure('public.fn_sync_khach_hang_seq()') AS fn");
    assert.deepEqual(seqAfterFail.rows, [{ seq: null, fn: null }], 'failed migration must roll back sequence and function creation');
    await pool.query("DELETE FROM khach_hang WHERE ma_khach_hang = 'KH1000000000000000'");
    await pool.query("DELETE FROM tai_khoan WHERE ma_tai_khoan = 'TK_OVERFLOW_TEST'");
    console.log('PASS A2 migration rejects out-of-range suffix and rolls back cleanly');

    // Rehearse real forward migration with existing KH97/TK_KH97
    await pool.query(migrationSql);
    const seqMeta = await pool.query(`
      SELECT data_type, start_value, min_value, max_value, cache_size, cycle
      FROM pg_sequences
      WHERE schemaname = 'public' AND sequencename = 'seq_khach_hang_id'
    `);
    assert.deepEqual(seqMeta.rows, [{
      data_type: 'bigint',
      start_value: '1',
      min_value: '1',
      max_value: '999999999999999',
      cache_size: '1',
      cycle: false,
    }]);

    // Verify existing KH97/TK_KH97 preserved
    const preserved = await pool.query(`
      SELECT k.ma_khach_hang, k.ma_tai_khoan, t.ten_dang_nhap
      FROM khach_hang k JOIN tai_khoan t USING (ma_tai_khoan)
      WHERE k.ma_khach_hang = 'KH97'
    `);
    assert.deepEqual(preserved.rows, [{
      ma_khach_hang: 'KH97',
      ma_tai_khoan: 'TK_KH97',
      ten_dang_nhap: 'pre_mig_97',
    }]);

    // Verify boundaries 98, 99, 100, 101
    for (const n of [98, 99, 100, 101]) {
      const { rows: [r] } = await pool.query(
        'SELECT fn_dang_ky_khach_hang($1, $2, $3, $4) AS result',
        [`boundary_${n}`, pwHash, `Boundary ${n}`, `0900000${String(n).padStart(3, '0')}`]
      );
      assert.equal(r.result, `Dang ky khach hang thanh cong: KH${n}`);
      const { rows } = await pool.query(`
        SELECT k.ma_khach_hang, k.ma_tai_khoan
        FROM khach_hang k JOIN tai_khoan t USING (ma_tai_khoan)
        WHERE t.ten_dang_nhap = $1
      `, [`boundary_${n}`]);
      assert.deepEqual(rows, [{ ma_khach_hang: `KH${n}`, ma_tai_khoan: `TK_KH${n}` }]);
    }
    console.log('PASS A2 boundaries 98, 99, 100, 101 allocated without truncation');

    // Verify rollback leaves no orphaned rows AND does NOT rewind sequence
    const rbClient = await pool.connect();
    try {
      await rbClient.query('BEGIN');
      const { rows: [r102] } = await rbClient.query(
        'SELECT fn_dang_ky_khach_hang($1, $2, $3, $4) AS result',
        ['rollback_102', pwHash, 'Rollback 102', '0900000102']
      );
      assert.equal(r102.result, 'Dang ky khach hang thanh cong: KH102');
      await rbClient.query('ROLLBACK');
    } finally {
      rbClient.release();
    }
    const orphanCheck = await pool.query(`
      SELECT count(*)::int AS c FROM tai_khoan WHERE ten_dang_nhap = 'rollback_102'
      UNION ALL
      SELECT count(*)::int AS c FROM khach_hang WHERE ma_khach_hang = 'KH102'
    `);
    assert.deepEqual(orphanCheck.rows.map((r) => r.c), [0, 0]);

    // Re-running migration and fn_sync_khach_hang_seq must NOT rewind past issued KH102
    await pool.query(migrationSql);
    await pool.query('SELECT fn_sync_khach_hang_seq()');
    const { rows: [r103] } = await pool.query(
      'SELECT fn_dang_ky_khach_hang($1, $2, $3, $4) AS result',
      ['after_rollback_103', pwHash, 'After Rollback 103', '0900000103']
    );
    assert.equal(r103.result, 'Dang ky khach hang thanh cong: KH103');
    console.log('PASS A2 rollback preserves referential integrity and never rewinds sequence');

    // Verify orphaned TK_KH<n> account without khach_hang row and leading-zero IDs advance sequence safely
    await pool.query(`
      INSERT INTO tai_khoan (ma_tai_khoan, ten_dang_nhap, mat_khau, vai_tro, trang_thai)
      VALUES ('TK_KH110', 'orphan_tk_110', $1, 'Khach hang', 'Bi khoa')
    `, [pwHash]);
    const { rows: [syncRes] } = await pool.query('SELECT fn_sync_khach_hang_seq() AS watermark');
    assert.equal(Number(syncRes.watermark), 110);
    await pool.query(`
      INSERT INTO tai_khoan (ma_tai_khoan, ten_dang_nhap, mat_khau, vai_tro, trang_thai)
      VALUES ('TK_KH00120', 'leading_zero_120', $1, 'Khach hang', 'Bi khoa')
    `, [pwHash]);
    await pool.query(`
      INSERT INTO khach_hang (ma_khach_hang, ho_va_ten, sdt, ma_tai_khoan)
      VALUES ('KH00120', 'Leading Zero 120', '0900000120', 'TK_KH00120')
    `);
    const { rows: [syncLeading] } = await pool.query('SELECT fn_sync_khach_hang_seq() AS watermark');
    assert.equal(Number(syncLeading.watermark), 120);
    const { rows: [r121] } = await pool.query(
      'SELECT fn_dang_ky_khach_hang($1, $2, $3, $4) AS result',
      ['after_orphan_121', pwHash, 'After Orphan 121', '0900000121']
    );
    assert.equal(r121.result, 'Dang ky khach hang thanh cong: KH121');
    console.log('PASS A2 sync accounts for associated TK_KH<n> and leading-zero identifiers');

    // Verify advisory lock coordinates fn_sync_khach_hang_seq() vs concurrent fn_dang_ky_khach_hang()
    const syncHolder = await pool.connect();
    const regWaiter = await pool.connect();
    try {
      await syncHolder.query('BEGIN');
      await syncHolder.query('SELECT fn_sync_khach_hang_seq()');
      const { rows: [{ pid: holderPid }] } = await syncHolder.query('SELECT pg_backend_pid() AS pid');
      await regWaiter.query('BEGIN');
      await regWaiter.query("SET LOCAL lock_timeout = '5s'");
      const regPromise = regWaiter.query(
        'SELECT fn_dang_ky_khach_hang($1, $2, $3, $4) AS result',
        ['wait_sync_122', pwHash, 'Wait Sync 122', '0900000122']
      );
      let sawWaiting = false;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const { rows } = await pool.query(`
          SELECT 1 FROM pg_stat_activity
          WHERE wait_event_type = 'Lock'
            AND wait_event = 'advisory'
            AND $1 = ANY(pg_blocking_pids(pid))
        `, [holderPid]);
        if (rows.length) { sawWaiting = true; break; }
        await new Promise((r) => setTimeout(r, 25));
      }
      assert(sawWaiting, 'registration must wait on advisory lock while fn_sync_khach_hang_seq holds it');
      await syncHolder.query('COMMIT');
      const { rows: [waitRes] } = await regPromise;
      assert.equal(waitRes.result, 'Dang ky khach hang thanh cong: KH122');
      await regWaiter.query('COMMIT');
      console.log('PASS A2 fn_sync_khach_hang_seq coordinates safely with concurrent registration');
    } finally {
      await syncHolder.query('ROLLBACK').catch(() => {});
      await regWaiter.query('ROLLBACK').catch(() => {});
      syncHolder.release();
      regWaiter.release();
    }

    // Concurrent registrations: 12 independent connections with distinct usernames
    const concurrency = 12;
    const prefix = 'conc_' + randomBytes(4).toString('hex') + '_';
    const results = await Promise.all(
      Array.from({ length: concurrency }, async (_, i) => {
        const c = await pool.connect();
        try {
          await c.query("SET statement_timeout = '10s'");
          const { rows: [r] } = await c.query(
            'SELECT fn_dang_ky_khach_hang($1, $2, $3, $4) AS result',
            [`${prefix}${i}`, pwHash, `Concurrent ${i}`, `09100000${String(i).padStart(2, '0')}`]
          );
          return r.result;
        } finally {
          c.release();
        }
      })
    );
    const ids = results.map((msg) => {
      const m = msg.match(/^Dang ky khach hang thanh cong: (KH\d+)$/);
      assert(m, `unexpected registration message: ${msg}`);
      return m[1];
    });
    assert.equal(new Set(ids).size, concurrency, 'all concurrent registrations must receive distinct IDs');
    const fkCount = await pool.query(`
      SELECT count(*)::int AS c
      FROM khach_hang k JOIN tai_khoan t USING (ma_tai_khoan)
      WHERE t.ten_dang_nhap LIKE $1
        AND k.ma_khach_hang = ANY($2::text[])
    `, [`${prefix}%`, ids]);
    assert.equal(fkCount.rows[0].c, concurrency);
    console.log(`PASS A2 ${concurrency} concurrent distinct registrations yielded distinct IDs and valid FKs`);

    // Concurrent duplicate username registrations: exactly 1 succeeds, others rejected cleanly
    const dupUser = 'dup_' + randomBytes(4).toString('hex');
    const dupAttempts = 6;
    const dupOutcomes = await Promise.all(
      Array.from({ length: dupAttempts }, async () => {
        const c = await pool.connect();
        try {
          await c.query("SET statement_timeout = '10s'");
          const { rows: [r] } = await c.query(
            'SELECT fn_dang_ky_khach_hang($1, $2, $3, $4) AS result',
            [dupUser, pwHash, 'Duplicate Test', '0920000000']
          );
          return { ok: r.result.startsWith('Dang ky khach hang thanh cong:'), msg: r.result };
        } catch (e) {
          if (e.code === '23505' && e.constraint === 'tai_khoan_ten_dang_nhap_key') {
            return { ok: false, msg: e.constraint };
          }
          throw e;
        } finally {
          c.release();
        }
      })
    );
    assert.equal(dupOutcomes.filter((o) => o.ok).length, 1, 'exactly one duplicate username registration may succeed');
    for (const o of dupOutcomes.filter((x) => !x.ok)) {
      assert(
        o.msg === 'Ten dang nhap da ton tai' || o.msg === 'tai_khoan_ten_dang_nhap_key',
        `unexpected duplicate username rejection: ${o.msg}`
      );
    }
    const dupDbCheck = await pool.query(`
      SELECT count(*)::int AS c
      FROM tai_khoan t JOIN khach_hang k USING (ma_tai_khoan)
      WHERE t.ten_dang_nhap = $1
    `, [dupUser]);
    assert.equal(dupDbCheck.rows[0].c, 1);
    const dupOrphans = await pool.query(`
      SELECT count(*)::int AS c
      FROM khach_hang k LEFT JOIN tai_khoan t USING (ma_tai_khoan)
      WHERE t.ma_tai_khoan IS NULL
    `);
    assert.equal(dupOrphans.rows[0].c, 0);
    console.log('PASS A2 concurrent duplicate username handled atomically with zero orphans');

    // Verify MAXVALUE exhaustion raises 2200H (no wrap-around/cycle) on disposable _mig DB
    await pool.query("SELECT setval('seq_khach_hang_id', 999999999999999, true)");
    await assert.rejects(
      pool.query("SELECT nextval('seq_khach_hang_id')"),
      (e) => e.code === '2200H'
    );
    console.log('PASS A2 seq_khach_hang_id rejects exhaustion with 2200H (NO CYCLE)');
  } finally {
    await pool.end();
  }
}

async function testBigDataFixture(bigDb) {
  const pool = makePool(bigDb);
  try {
    await assertTarget(pool, bigDb);
    const rawSql = fs.readFileSync('database/fixtures/07_big_data.sql', 'utf8');
    // Strip psql meta-commands (\timing on) for node-postgres execution
    const bigDataSql = rawSql.replace(/^\\.*$/gm, '');
    await pool.query(bigDataSql);

    const expectedPitches = Array.from(
      { length: 100 },
      (_, i) => `S${i + 1 < 100 ? String(i + 1).padStart(2, '0') : String(i + 1)}`
    );
    const { rows: [pitchStats] } = await pool.query(`
      SELECT
        count(*)::int AS total,
        count(DISTINCT ma_san)::int AS distinct_ids,
        bool_or(ma_san = 'S100') AS has_s100
      FROM san_bong
      WHERE ma_san = ANY($1::text[])
    `, [expectedPitches]);
    assert.deepEqual(pitchStats, { total: 100, distinct_ids: 100, has_s100: true });

    const { rows: [bookingStats] } = await pool.query(`
      SELECT
        count(*)::int AS total,
        count(*) FILTER (WHERE ma_san = 'S100')::int AS s100_bookings
      FROM dat_san
      WHERE ma_dat_san LIKE 'DS_BIG_%'
    `);
    assert.equal(bookingStats.total, 5000);
    assert(bookingStats.s100_bookings > 0, 'S100 must receive fixture bookings');

    const { rows: [dups] } = await pool.query(`
      SELECT count(*)::int AS total FROM (
        SELECT ma_san, ngay_dat, ma_khung_gio
        FROM dat_san
        WHERE trang_thai_dat IS DISTINCT FROM 'Da huy'
        GROUP BY ma_san, ngay_dat, ma_khung_gio
        HAVING count(*) > 1
      ) d
    `);
    assert.equal(dups.total, 0);
    const { rows: [billing] } = await pool.query(`
      SELECT (SELECT count(*) FROM dat_san)::int AS bookings,
             (SELECT count(*) FROM thanh_toan)::int AS invoices,
             (SELECT count(*) FROM chi_tiet_dich_vu)::int AS details,
             count(*) FILTER (WHERE tt.ma_dat_san IS NULL OR
               (trang_thai_thanh_toan='Da thanh toan' AND trang_thai_dat IS DISTINCT FROM 'Da xac nhan')
               OR tong_tien IS DISTINCT FROM tong_tien_san + tong_tien_dich_vu
               OR tong_tien_dich_vu IS DISTINCT FROM coalesce(d.amount,0))::int AS invalid
      FROM dat_san LEFT JOIN thanh_toan tt USING(ma_dat_san)
      LEFT JOIN (SELECT ma_dat_san, sum(thanh_tien) AS amount FROM chi_tiet_dich_vu
                 GROUP BY ma_dat_san) d USING(ma_dat_san)`);
    assert.deepEqual(billing, { bookings: 5120, invoices: 5120, details: 1710, invalid: 0 });
    const { rows: [history] } = await pool.query(`
      SELECT count(*) FILTER (WHERE num_nonnulls(thoi_diem_tao, thoi_diem_xac_nhan,
          thoi_diem_huy, thoi_diem_thanh_toan) > 0)::int AS timestamps,
          sum(tong_tien) FILTER (WHERE trang_thai_thanh_toan='Da thanh toan')::int AS revenue
      FROM dat_san JOIN thanh_toan USING(ma_dat_san)`);
    assert.deepEqual(history, { timestamps: 0, revenue: 1535196000 });
    console.log(`PASS A2 fixture 07_big_data.sql produced 100 distinct pitches (including S100) and 5000 bookings (${bookingStats.s100_bookings} on S100)`);
  } finally {
    await pool.end();
  }
}

async function main() {
  const guardsDb = `${DB_USER}_guards`;
  const pool = makePool(guardsDb);
  try {
    await assertTarget(pool, guardsDb);
    await require('./payment-guards')(pool);
  } finally {
    await pool.end();
  }
  const migDb = `${DB_USER}_mig`;
  const bigDb = `${DB_USER}_big`;
  await testBoundariesAndSync(migDb);
  await testBigDataFixture(bigDb);
}

main().catch((error) => {
  console.error('FAIL A2:', error);
  process.exitCode = 1;
});
