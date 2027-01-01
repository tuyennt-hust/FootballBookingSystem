// Disposable _ops database supplied only by the regression launcher.
const assert = require('node:assert/strict');
const path = require('node:path');
const { DB_HOST, DB_USER, DB_NAME } = process.env;
assert.equal(DB_HOST, '127.0.0.1');
assert.match(DB_USER, /^fb_[0-9a-f]{24}$/);
assert.equal(DB_NAME, DB_USER + '_app');
assert(path.basename(process.cwd()).startsWith(DB_USER));
process.env.DB_NAME = DB_USER + '_ops';
const db = require('../../src/config/database');
const owner = require('../../src/services/ownerService');
const pitches = require('../../src/repositories/pitchRepository');
const bookings = require('../../src/repositories/bookingRepository');
const user = { role: 'Chu san', ownerId: 'CSOPS' };
const foreign = { role: 'Chu san', ownerId: 'CS01' };
const now = "(clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')";
const status = value => owner.updatePitchStatus('SOPS', value, user);
const detail = id => owner.getBookingDetail(id, user);
const booking = (client, id, day) => client.query(
  `SELECT fn_dat_san_bong($1,'KH01','SOPS','KG01',${now}::date+$2::int) AS result`, [id, day],
).then(r => r.rows[0].result);
const cancel = (id, executor = db) => executor.query('SELECT fn_huy_don_dat_san($1)', [id]);
const blocked = id => assert.rejects(status('Bao tri'), e => e.status === 409 && e.message.includes(id));
const unavailable = 'San khong ton tai hoac khong hoat dong';
const created = 'Dat san thanh cong';

// Launch the waiter after obtaining the first lock. Observe its actual wait before committing.
async function race(holder, waiter, beforeRelease = async () => {}) {
  const client = await db.pool.connect();
  let pending;
  try {
    await client.query('BEGIN');
    await holder(client);
    pending = waiter();
    pending.catch(() => {});
    const until = Date.now() + 5000;
    while (true) {
      const { rowCount } = await client.query(`
        SELECT 1 FROM pg_stat_activity
        WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid)) AND datname = current_database()
      `);
      if (rowCount) break;
      assert(Date.now() < until, 'Expected independent operation to wait on holder');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    await beforeRelease(client);
    await client.query('COMMIT');
    return await pending;
  } finally {
    await client.query('ROLLBACK');
    client.release();
    if (pending) await pending.catch(() => {});
  }
}

async function run() {
  const { rows: [info] } = await db.query(`
    SELECT current_database() AS db, current_user AS role, current_setting('cluster_name') AS cluster
  `);
  assert.deepEqual(info, { db: DB_USER + '_ops', role: DB_USER, cluster: DB_USER });
  await db.query(`
    INSERT INTO tai_khoan VALUES ('TK_OPS','owner_ops',md5(random()::text),'Chu san','Hoat dong');
    INSERT INTO chu_san VALUES ('CSOPS','Nguyễn Anh','0900000101','TK_OPS');
    SELECT fn_them_san_bong('SOPS','Sân kiểm thử','Hà Nội','San 5 nguoi',150000,'CSOPS','KV01');
    INSERT INTO khung_gio VALUES ('KGOPS','00:00','24:00',false)
  `);
  const { rows } = await db.query(`
    SELECT fn_owner_booking_state('Cho xac nhan',true,'2026-01-01 10:00','2026-01-01 12:00',
             timestamp '2026-01-01' + t) AS state
    FROM unnest(ARRAY[time '09:59:59.999999','10:00','10:00:01','12:00']) t
  `);
  assert.deepEqual(rows.map(x => x.state), ['pending','started','started','ended']);
  await status('Bao tri');
  await status('Hoat dong');
  assert.equal(await booking(db, 'DSOLD', -2), created);
  await status('Bao tri');
  await status('Hoat dong');
  assert.equal(await booking(db, 'DSPLAN', 3), created);
  await blocked('DSPLAN');
  await assert.rejects(owner.confirmBooking('DSPLAN', foreign), { status: 404 });
  await assert.rejects(owner.updatePitchStatus('SOPS', 'Bao tri', foreign), { status: 404 });
  await assert.rejects(owner.confirmBooking('DSOLD', user), { code: 'BOOKING_ALREADY_STARTED' });
  assert.equal((await detail('DSOLD')).bookingStatus.label, 'Ca đã kết thúc');
  assert((await detail('DSPLAN')).sdt_khach_hang);
  await assert.rejects(owner.getBookingDetail('DSPLAN', foreign), { status: 404 });
  const ids = async (query, viewer = user) =>
    (await owner.getBookingList(query, viewer)).bookings.map(row => row.ma_dat_san);
  const plan = await detail('DSPLAN');
  assert(plan.thoi_diem_tao);
  assert.equal(plan.thoi_diem_xac_nhan, null);
  assert.deepEqual(plan.services, []);
  assert.deepEqual(await ids({ q: 'san kiem thu', pitch: 'SOPS', time: 'upcoming',
    status: 'valid', finance: 'not_eligible', date: plan.ngay_dat }), ['DSPLAN']);
  assert.deepEqual(await ids({ q: 'dsplan' }, foreign), []);
  assert.deepEqual(await ids({ q: '%_' }), []);
  assert.deepEqual(await ids({ q: plan.ten_khach_hang, time: 'past', status: 'waiting' }), ['DSOLD']);
  const dashboard = await owner.getDashboard(user);
  const overview = await owner.getOverview(user);
  assert.equal(overview.pendingCount, 1);
  assert.deepEqual(overview.pending.map(row => row.ma_dat_san), ['DSPLAN']);
  const schedule = (date, viewer = user) => owner.getSchedule({ date, pitch: 'SOPS' }, viewer);
  const slotState = async (date, id = 'KG01') =>
    (await schedule(date)).slots.find(row => row.ma_khung_gio === id).cells[0].state;
  await assert.rejects(schedule(plan.ngay_dat, foreign), { status: 404 });
  assert.equal(await slotState(plan.ngay_dat), 'pending');
  assert.equal(await slotState((await detail('DSOLD')).ngay_dat), 'expired');
  const list = await owner.getBookingList({ status: 'pending' }, user);
  assert.equal(dashboard.stats.pendingBookings, 1);
  assert.equal(list.pitches[0].so_don_cho_xac_nhan, 1);
  assert.equal((await owner.getBookingList({}, user)).bookings.length, 2);
  for (const result of [dashboard.recentBookings, list.bookings]) {
    assert.deepEqual(result.map(x => x.ma_dat_san), ['DSPLAN']);
    assert(!Object.hasOwn(result[0], 'sdt_khach_hang'));
    assert(result[0].canConfirm);
  }
  await owner.confirmBooking('DSPLAN', user);
  assert.equal(await slotState(plan.ngay_dat), 'confirmed');
  assert((await detail('DSPLAN')).thoi_diem_xac_nhan);
  await assert.rejects(owner.confirmBooking('DSPLAN', user), { code: 'BOOKING_NOT_PENDING' });
  await blocked('DSPLAN');
  await cancel('DSPLAN');
  assert.equal(await slotState(plan.ngay_dat), 'available');
  assert((await detail('DSPLAN')).thoi_diem_huy);
  assert.deepEqual(await ids({ finance: 'not_required', status: 'cancelled' }), ['DSPLAN']);
  await status('Bao tri');
  await status('Hoat dong');
  await db.query(`INSERT INTO dat_san(ma_dat_san,ma_san,ma_khach_hang,ma_khung_gio,ngay_dat,trang_thai_dat)
    VALUES ('DSNOW','SOPS','KH01','KGOPS',${now}::date,'Cho xac nhan')`);
  await blocked('DSNOW');
  assert.deepEqual(await ids({ time: 'live' }), []); // pending past its start, not confirmed activity
  assert.equal(await slotState(undefined, 'KGOPS'), 'expired');
  assert.equal((await owner.getOverview(user)).financial.valid, 1);
  assert.equal((await detail('DSNOW')).bookingStatus.label, 'Đã qua giờ bắt đầu');
  await db.query("UPDATE dat_san SET trang_thai_dat=NULL WHERE ma_dat_san='DSNOW'");
  assert.equal(await slotState(undefined, 'KGOPS'), 'review');
  const unknownDay = await owner.getOverview(user);
  assert.equal(unknownDay.financial.valid, 0);
  assert.equal(unknownDay.financial.exceptions, 1);
  await blocked('DSNOW');
  assert.equal((await detail('DSNOW')).bookingStatus.label, 'Cần kiểm tra');
  await cancel('DSNOW');
  console.log('PASS owner clock, actionable scope, contact projection and maintenance states');

  await assert.rejects(race(async c => assert.equal(await booking(c, 'DSNEW', 5), created),
    () => status('Bao tri')), { status: 409 });
  await cancel('DSNEW');
  assert.equal(await race(c => c.query("UPDATE san_bong SET trang_thai='Bao tri' WHERE ma_san='SOPS'"),
    () => booking(db,'DSSTALE',6)), unavailable);
  assert.equal(await pitches.findPublicById('SOPS'), null);
  await status('Hoat dong');
  const staleDate = (await db.query(`SELECT (${now}::date+6)::text AS day`)).rows[0].day;
  assert((await pitches.findAvailability('SOPS', staleDate)).length);
  assert.equal(await booking(db, 'DSKEEP', 7), created);
  const lock = c => c.query("UPDATE tai_khoan SET trang_thai='Bi khoa' WHERE ma_tai_khoan='TK_OPS'");
  assert.equal(await race(lock, () => booking(db,'DSSTALE',6)), unavailable);
  assert.equal(await pitches.findPublicById('SOPS'), null);
  assert.deepEqual(await pitches.findAvailability('SOPS', staleDate), []);
  assert(!(await pitches.findFeatured(100)).some(x => x.ma_san === 'SOPS'));
  assert.equal((await pitches.findPublicPitches({
    keyword: 'Sân kiểm thử', sortSql: 'sb.ma_san', limit: 10, offset: 0,
  })).total, 0);
  await assert.rejects(bookings.createBooking({
    customerId: 'KH01', pitchId: 'SOPS', slotId: 'KG01', bookingDate: staleDate,
  }), { code: 'BOOKING_FUNCTION_FAILED' });
  assert((await bookings.findCustomerBookingById('DSKEEP', 'KH01')).ma_thanh_toan);
  const receipt = () => require('../../src/repositories/paymentRepository').getTransactionBundle('DSKEEP', 'KH01');
  assert.equal((await receipt()).booking.bookable, false);
  await assert.rejects(owner.confirmBooking('DSKEEP', user), { code: 'PITCH_UNAVAILABLE' });
  assert.equal((await owner.getDashboard(user)).stats.pendingBookings, 0);
  assert.equal((await owner.getOverview(user)).pendingCount, 0);
  assert.equal(await slotState(staleDate), 'unavailable');
  const unlock = () => db.query("UPDATE tai_khoan SET trang_thai='Hoat dong' WHERE ma_tai_khoan='TK_OPS'");
  await unlock();
  assert(await pitches.findPublicById('SOPS'));
  assert.equal((await receipt()).booking.bookable, true);
  await race(async c => assert.equal(await booking(c, 'DSFIRST', 6), created), () => lock(db));
  assert(await bookings.findCustomerBookingById('DSFIRST', 'KH01'));
  await unlock();
  console.log('PASS owner lock and maintenance vs booking in both orders, stale checkout, preserved history');

  await assert.rejects(race(c => cancel('DSKEEP', c), () => owner.confirmBooking('DSKEEP', user)),
    { code: 'BOOKING_NOT_PENDING' });
  await race(c => c.query("SELECT fn_xac_nhan_don_dat_san('DSFIRST')"), () => cancel('DSFIRST'));
  const [result] = (await db.query(`SELECT trang_thai_dat, thoi_diem_xac_nhan <= thoi_diem_huy AS ordered
    FROM dat_san WHERE ma_dat_san = 'DSFIRST'`)).rows;
  assert.deepEqual(result, { trang_thai_dat: 'Da huy', ordered: true });
  // The new slot and date use the same instant even when the test crosses midnight.
  const { rows: [boundary] } = await db.query(`SELECT (${now} + interval '2 seconds')::text AS t`);
  await db.query("INSERT INTO khung_gio VALUES ('KGRACE',$1::timestamp::time,'24:00',false)", [boundary.t]);
  await db.query(`INSERT INTO dat_san(ma_dat_san,ma_san,ma_khach_hang,ma_khung_gio,ngay_dat)
    VALUES ('DSBOUND','SOPS','KH01','KGRACE',$1::timestamp::date)`, [boundary.t]);
  await assert.rejects(race(async c => {
    const { rows: [row] } = await c.query(`
      SELECT ngay_dat + gio_bat_dau > ${now} AS future FROM dat_san JOIN khung_gio USING(ma_khung_gio)
      WHERE ma_dat_san='DSBOUND' FOR UPDATE OF dat_san`);
    assert(row.future);
  }, () => owner.confirmBooking('DSBOUND', user), c => c.query(`
      SELECT pg_sleep_until((ngay_dat + gio_bat_dau) AT TIME ZONE 'Asia/Ho_Chi_Minh')
      FROM dat_san JOIN khung_gio USING(ma_khung_gio) WHERE ma_dat_san='DSBOUND'`)),
  { code: 'BOOKING_ALREADY_STARTED' });
  assert.equal((await db.query("SELECT thoi_diem_xac_nhan FROM dat_san WHERE ma_dat_san='DSBOUND'")).rows[0].thoi_diem_xac_nhan, null);
  console.log('PASS confirmation vs cancellation, clock rechecked after row wait across start');
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => db.close());
