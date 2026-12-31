// Called only after the regression runner has verified its disposable target.
const assert = require('node:assert/strict');
const fs = require('node:fs');

const actions = {
  pay: ['fn_thanh_toan_hoa_don($1)', 'Thanh toan hoa don thanh cong'],
  add: ["fn_them_dich_vu_cho_don($1,'DV01',1)", 'Them dich vu vao don thanh cong'],
  addOther: ["fn_them_dich_vu_cho_don($1,'DV03',2)", 'Them dich vu vao don thanh cong'],
  reprice: [null, '12000.00'],
  cancel: ['fn_huy_don_dat_san($1)', 'Huy don dat san thanh cong'],
};

async function invoke(client, action, id) {
  if (action === 'reprice') {
    const { rows } = await client.query("UPDATE dich_vu SET don_gia=12000 WHERE ma_dich_vu='DV01' RETURNING don_gia");
    return rows[0].don_gia;
  }
  const { rows } = await client.query(`SELECT ${actions[action][0]} AS result`, [id]);
  return rows[0].result;
}

async function snapshot(pool, id) {
  const { rows } = await pool.query(`
    SELECT to_jsonb(ds) AS booking, to_jsonb(tt) AS invoice,
      (SELECT jsonb_agg(d ORDER BY ma_dich_vu, don_gia) FROM chi_tiet_dich_vu d
       WHERE d.ma_dat_san=ds.ma_dat_san) AS details
    FROM dat_san ds LEFT JOIN thanh_toan tt USING(ma_dat_san)
    WHERE ds.ma_dat_san=$1`, [id]);
  return rows;
}

async function rejectBoth(pool, id, reason) {
  const before = await snapshot(pool, id);
  for (const action of ['pay', 'add']) {
    const result = await invoke(pool, action, id);
    assert.match(result, reason);
    assert.deepEqual(await snapshot(pool, id), before);
  }
}

async function create(pool, n, status = 'Da xac nhan') {
  const id = 'GUARD' + n;
  await pool.query(`
    INSERT INTO dat_san(ma_dat_san,ngay_dat,trang_thai_dat,ma_san,ma_khach_hang,ma_khung_gio)
    VALUES ($1, DATE '2099-03-01' + $2::int, $3, 'S01', 'KH01', 'KG01')`, [id, n, status]);
  return id;
}

async function race(pool, n, first, second, expected, quantity, rollback = false) {
  const id = await create(pool, n);
  const priceChange = first === 'reprice' || second === 'reprice';
  if (priceChange) assert.equal(await invoke(pool, 'add', id), actions.add[1]);
  const holder = await pool.connect();
  const waiter = await pool.connect();
  let pending;
  try {
    await holder.query('BEGIN');
    assert.equal(await invoke(holder, first, id), actions[first][1]);
    await waiter.query('BEGIN');
    await waiter.query("SET LOCAL lock_timeout = '12s'");
    pending = invoke(waiter, second, id).catch(error => ({ error }));
    const deadline = Date.now() + 8000;
    let blocked = false;
    while (!blocked && Date.now() < deadline) {
      const { rows } = await holder.query('SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS blocked',
        [waiter.processID]);
      blocked = rows[0].blocked;
    }
    assert(blocked, `${second} must wait for ${first}`);
    await holder.query(rollback ? 'ROLLBACK' : 'COMMIT');
    const result = await pending;
    if (result.error) throw result.error;
    assert.equal(result, expected);
    await waiter.query('COMMIT');
    const [{ booking, invoice, details }] = await snapshot(pool, id);
    const cancelled = expected === actions.cancel[1] || first === 'cancel';
    const paid = (first === 'pay' && !rollback) || expected === actions.pay[1];
    assert.equal(booking.trang_thai_dat, cancelled ? 'Da huy' : 'Da xac nhan');
    assert.equal(invoice.trang_thai_thanh_toan, paid ? 'Da thanh toan' : 'Chua thanh toan');
    const expectedLines = quantity ? [['DV01', 10000, quantity]] : [];
    if (second === 'addOther') expectedLines.push(['DV03', 20000, 2]);
    if (first === 'reprice' && !rollback) expectedLines.push(['DV01', 12000, 1]);
    assert.deepEqual((details ?? []).map(d => [d.ma_dich_vu, d.don_gia, d.so_luong]), expectedLines);
    let amount = 0;
    for (const line of details ?? []) {
      assert.equal(line.thanh_tien, line.don_gia * line.so_luong);
      amount += line.thanh_tien;
    }
    // Cancellation retains service history but zeroes the bill.
    assert.equal(invoice.tong_tien_dich_vu, cancelled ? 0 : amount);
    assert.equal(invoice.tong_tien, cancelled ? 0 : booking.tien_san + amount);
    console.log('PASS guards', first, rollback ? 'rollback' : 'commit', 'then', second);
  } finally {
    await holder.query('ROLLBACK').catch(() => {});
    await pending;
    await waiter.query('ROLLBACK').catch(() => {});
    holder.release();
    waiter.release();
    if (priceChange) await pool.query("UPDATE dich_vu SET don_gia=10000 WHERE ma_dich_vu='DV01'");
  }
}

// Hold the booking until both real application transactions are queued.
// The first waits for the row, the second for the first transaction's lock.
async function orderedPair(pool, id, first, second) {
  const gate = await pool.connect();
  const operations = [];
  try {
    await gate.query('BEGIN');
    await gate.query('SELECT 1 FROM dat_san WHERE ma_dat_san=$1 FOR UPDATE', [id]);
    let blocker = gate.processID;
    for (const run of [first, second]) {
      operations.push(run().then(() => 'ok', e => e.code || e.message));
      const deadline = Date.now() + 8000;
      let waiting;
      do {
        const { rows } = await pool.query(`
          SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND $1=ANY(pg_blocking_pids(pid))`, [blocker]);
        waiting = rows[0];
      } while (!waiting && Date.now() < deadline);
      assert(waiting, 'Expected a blocked transaction for ' + id);
      blocker = waiting.pid;
    }
  } finally {
    await gate.query('ROLLBACK');
    gate.release();
  }
  return Promise.all(operations);
}

async function repositoryGuards(pool) {
  // a2.js already verified this isolated database. Bind the application pool
  // to it before loading any repositories and verify that pool independently.
  const { DB_NAME, DB_USER } = process.env;
  process.env.DB_NAME = DB_USER + '_guards';
  const db = require('../../src/config/database');
  process.env.DB_NAME = DB_NAME;
  try {
    const { rows: [target] } = await db.query(
      "SELECT current_database() AS db, current_user AS role, current_setting('cluster_name') AS cluster");
    assert.deepEqual(target, { db: DB_USER + '_guards', role: DB_USER, cluster: DB_USER });
    const payments = require('../../src/repositories/paymentRepository');
    const bookings = require('../../src/repositories/bookingRepository');
    let n = 20;
    const history = await create(pool, n++);
    const service = { bookingId: history, customerId: 'KH01', serviceId: 'DV01' };
    for (const [price, quantity] of [[10000, 20], [12000, 1], [10000, 1]]) {
      await pool.query("UPDATE dich_vu SET don_gia=$1 WHERE ma_dich_vu='DV01'", [price]);
      await payments.addService({ ...service, quantity });
    }
    const [saved] = await snapshot(pool, history);
    assert.deepEqual(saved.details.map(d => [d.don_gia, d.so_luong, d.thanh_tien]),
      [[10000, 21, 210000], [12000, 1, 12000]]);
    assert.equal(saved.invoice.tong_tien_dich_vu, 222000);
    const { booking: preview } = await payments.getTransactionBundle(history, service.customerId);
    await payments.removeService({ ...service, review: {
      total: saved.invoice.tong_tien, quantity: 22, amount: 222000, version: preview.version,
    } });
    const [removed] = await snapshot(pool, history);
    assert.equal(removed.details, null);
    assert.equal(removed.invoice.tong_tien, removed.booking.tien_san);
    console.log('PASS price return 10000 -> 12000 -> 10000, accumulation and whole-service removal');

    // The same quantity and amount can represent entirely different prices.
    const replacement = { ...service, bookingId: await create(pool, n++) };
    const setPrice = price => pool.query("UPDATE dich_vu SET don_gia=$1 WHERE ma_dich_vu='DV01'", [price]);
    try {
      await payments.addService({ ...replacement, quantity: 1 });
      await setPrice(12000);
      await payments.addService({ ...replacement, quantity: 1 });
      const { booking } = await payments.getTransactionBundle(replacement.bookingId, replacement.customerId);
      const review = { total: Number(booking.tong_tien), quantity: 2, amount: 22000, version: booking.version };
      await payments.removeService(replacement);
      await setPrice(11000);
      await payments.addService({ ...replacement, quantity: 2 });
      const before = await snapshot(pool, replacement.bookingId);
      assert.equal(before[0].invoice.tong_tien, review.total);
      assert.deepEqual(before[0].details.map(d => [d.so_luong, d.don_gia]), [[2, 11000]]);
      await assert.rejects(payments.removeService({ ...replacement, review }), { code: 'STALE_PREVIEW' });
      assert.deepEqual(await snapshot(pool, replacement.bookingId), before);
      console.log('PASS stale removal rejected despite equal quantity, subtotal and invoice total');
    } finally {
      await setPrice(10000);
    }

    const cases = [
      // first, second, second result, remaining quantity, paid, cancelled
      ['remove', 'pay', 'STALE_PREVIEW', 0, false, false],
      ['pay', 'remove', 'INVOICE_ALREADY_PAID', 1, true, false],
      ['remove', 'add', 'ok', 1, false, false],
      ['add', 'remove', 'STALE_PREVIEW', 2, false, false],
      ['cancel', 'cancel', 'STALE_PREVIEW', 1, false, true],
    ];
    for (let round = 0; round < 3; round++) {
      for (const [first, second, expected, quantity, paid, cancelled] of cases) {
        const bookingId = await create(pool, n++);
        const args = { ...service, bookingId };
        await payments.addService({ ...args, quantity: 1 });
        const { booking } = await payments.getTransactionBundle(bookingId, args.customerId);
        const total = Number(booking.tong_tien);
        const review = { total, version: booking.version };
        const operations = {
          remove: () => payments.removeService({ ...args, review: { ...review, quantity: 1, amount: 10000 } }),
          add: () => payments.addService({ ...args, quantity: 1 }),
          pay: () => payments.payInvoice({ ...args, review }),
          cancel: () => bookings.cancelBooking({ ...args, review }),
        };
        const results = await orderedPair(pool, bookingId, operations[first], operations[second]);
        assert.deepEqual(results, ['ok', expected], first + ' then ' + second);
        const [state] = await snapshot(pool, bookingId);
        assert.equal(state.booking.trang_thai_dat, cancelled ? 'Da huy' : 'Da xac nhan');
        assert.equal(state.invoice.trang_thai_thanh_toan, paid ? 'Da thanh toan' : 'Chua thanh toan');
        assert.deepEqual((state.details || []).map(d => [d.so_luong, d.don_gia, d.thanh_tien]),
          quantity ? [[quantity, 10000, quantity * 10000]] : []);
        assert.equal(state.invoice.tong_tien_dich_vu, cancelled ? 0 : quantity * 10000);
        assert.equal(state.invoice.tong_tien, cancelled ? 0 : state.booking.tien_san + quantity * 10000);
        // Each guard owns a distinct date. Only successful payment can add revenue.
        const { rows: revenue } = await pool.query(`
          SELECT so_luot_dat::int AS bookings, tong_doanh_thu::int AS amount
          FROM v_doanh_thu_theo_ngay_tung_san WHERE ngay_dat=$1 AND ma_san='S01'`,
        [state.booking.ngay_dat]);
        assert.deepEqual(revenue, paid ? [{ bookings: 1, amount: state.booking.tien_san + 10000 }] : []);
      }
    }
    const { rows } = await pool.query(`SELECT pid FROM pg_stat_activity
      WHERE datname=current_database() AND pid <> pg_backend_pid() AND state LIKE 'idle in transaction%'`);
    assert.deepEqual(rows, []);
    console.log('PASS three rounds of queued payment/removal, addition/removal and cancellation/cancellation');
  } finally {
    await db.close();
  }
}

module.exports = async function paymentGuards(pool) {
  const { rows: [demo] } = await pool.query(`
    SELECT count(*)::int AS pairs,
      count(*) FILTER (WHERE trang_thai_dat='Da xac nhan')::int AS confirmed,
      count(*) FILTER (WHERE trang_thai_dat='Cho xac nhan')::int AS pending,
      count(*) FILTER (WHERE trang_thai_thanh_toan='Da thanh toan')::int AS paid,
      sum(tong_tien) FILTER (WHERE trang_thai_thanh_toan='Da thanh toan')::int AS revenue
    FROM dat_san JOIN thanh_toan USING(ma_dat_san)`);
  assert.deepEqual(demo, { pairs: 120, confirmed: 92, pending: 10, paid: 69, revenue: 47794000 });
  const ids = [28,31,33,35,36,39,45,56,58,62,63,70,73,85,86,98].map(n => 'DS0' + n);
  const { rows: [fixed] } = await pool.query(`
    SELECT count(*)::int AS total, sum(tong_tien)::int AS amount
    FROM dat_san JOIN thanh_toan USING(ma_dat_san)
    WHERE ma_dat_san=ANY($1) AND trang_thai_dat='Da xac nhan'
      AND trang_thai_thanh_toan='Da thanh toan'`, [ids]);
  assert.deepEqual(fixed, { total: 16, amount: 15117000 });

  const definitions = `SELECT oid, proowner, proacl, replace(pg_get_functiondef(oid), chr(13), '') AS body
    FROM pg_proc WHERE pronamespace='public'::regnamespace AND prokind='f' ORDER BY oid`;
  const fresh = (await pool.query(definitions)).rows;
  await pool.query(fs.readFileSync('database/migrations/005_payment_service_guards.sql', 'utf8'));
  await pool.query(fs.readFileSync('database/migrations/007_service_price_history.sql', 'utf8'));
  await pool.query(fs.readFileSync('database/migrations/008_booking_payment_lifecycle.sql', 'utf8'));
  assert.deepEqual((await pool.query(definitions)).rows, fresh);

  await rejectBoth(pool, 'MISSING', /khong ton tai/);
  await rejectBoth(pool, await create(pool, 1, 'Cho xac nhan'), /chua duoc xac nhan/);
  await rejectBoth(pool, await create(pool, 2, null), /chua duoc xac nhan/);
  await rejectBoth(pool, await create(pool, 3, 'Da huy'), /da huy|da bi huy/);
  const id = await create(pool, 4);
  await pool.query('UPDATE thanh_toan SET trang_thai_thanh_toan=NULL WHERE ma_dat_san=$1', [id]);
  await rejectBoth(pool, id, /khong hop le/);
  await pool.query('DELETE FROM thanh_toan WHERE ma_dat_san=$1', [id]);
  await rejectBoth(pool, id, /Hoa don khong ton tai/);
  const paid = await create(pool, 5);
  assert.equal(await invoke(pool, 'pay', paid), actions.pay[1]);
  await rejectBoth(pool, paid, /da duoc thanh toan/);
  console.log('PASS guards demo, migration parity, rejected writes unchanged');

  await race(pool, 6, 'pay', 'pay', 'Hoa don da duoc thanh toan truoc do', 0);
  await race(pool, 7, 'pay', 'cancel', 'Don da thanh toan, khong the huy', 0);
  await race(pool, 8, 'cancel', 'pay', 'Khong the thanh toan don da huy', 0);
  await race(pool, 9, 'pay', 'add', 'Hoa don da duoc thanh toan truoc do', 0);
  await race(pool, 10, 'add', 'pay', actions.pay[1], 1);
  await race(pool, 11, 'add', 'cancel', actions.cancel[1], 1);
  await race(pool, 12, 'cancel', 'add', 'Don dat san khong ton tai hoac da bi huy', 0);
  await race(pool, 13, 'add', 'add', actions.add[1], 2);
  await race(pool, 14, 'pay', 'add', actions.add[1], 1, true);
  await race(pool, 15, 'add', 'addOther', actions.addOther[1], 1);
  await race(pool, 16, 'add', 'pay', actions.pay[1], 0, true);
  await race(pool, 17, 'reprice', 'add', actions.add[1], 1);
  await race(pool, 18, 'add', 'reprice', actions.reprice[1], 2);
  await race(pool, 19, 'reprice', 'add', actions.add[1], 2, true);
  await repositoryGuards(pool);
};
