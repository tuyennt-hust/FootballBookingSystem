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

async function browserCheckout(browser, { customer, owner }, slot, post) {
  const { rows: [day] } = await db.query('SELECT ($1::date + 7)::text AS date', [slot.date]);
  const [name, value] = customer.cookie.split('=');
  const openPage = async javaScriptEnabled => {
    const context = await browser.newContext({ javaScriptEnabled, viewport: { width: 390, height: 844 } });
    await context.addCookies([{ name, value, url: origin }]);
    await context.route('**/*', r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
    context.setDefaultTimeout(8000);
    return context.newPage();
  };
  const page = await openPage(true);
  await page.goto(origin + '/san-bong/' + slot.pitchId + '?' + new URLSearchParams({ date: day.date, slotId: slot.slotId }));
  assert(await page.isEnabled('[data-booking-submit]'));
  await page.locator('.fb-other-day summary').click();
  await page.locator('#booking-date').fill(slot.date);
  assert(await page.isDisabled('[data-booking-submit]'));
  assert.equal(await page.locator('input[name=slotId]:checked').count(), 0);
  await page.goto(origin + '/dat-san/tao?' + new URLSearchParams({ ...slot, date: day.date }));
  const submit = page.getByRole('button', { name: 'Gửi yêu cầu đặt sân' });
  let submissions = 0;
  page.on('request', request => {
    if (request.url() === origin + '/dat-san' && request.method() === 'POST') submissions++;
  });
  const locked = await submit.evaluate(button => {
    button.click();
    button.click();
    return button.disabled;
  });
  assert(locked, 'booking button locks synchronously during submission');
  await page.waitForURL(/\/dat-san\/DS\d+$/);
  assert.equal(submissions, 1);
  const id = page.url().split('/').pop();
  const detail = origin + '/dat-san/' + id;
  const receipt = detail + '/hoa-don';
  assert.match(await page.textContent('main'), /Chưa thể thanh toán/);
  await page.reload();
  assert.doesNotMatch(await page.textContent('body'), /Đã gửi yêu cầu/);
  assert.equal(submissions, 1);
  await post(owner, '/api/owners/bookings/' + id + '/confirm', 200);
  const services = origin + '/dat-san/' + id + '/dich-vu';
  await page.goto(services);
  await page.selectOption('#serviceId', 'DV01');
  await page.fill('#quantity', '1e1');
  assert.match(await page.textContent('#service-error'), /Nhập số nguyên từ 1 đến 20/);
  assert.equal(await page.isVisible('[data-preview]'), false);
  await page.fill('#quantity', '1');
  await page.getByRole('button', { name: 'Tăng số lượng' }).press('Enter');
  assert.equal(await page.inputValue('#quantity'), '2');
  assert.match(await page.textContent('[data-increment]'), /20\.000/);
  assert.match(await page.textContent('[data-result]'), /260\.000/);
  // The redirect returns to the same URL. The remove link is present in the
  // HTML before the deferred script binds its keyboard-accessible dialog.
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
    page.getByRole('button', { name: 'Thêm vào đơn' }).press('Enter'),
  ]);
  assert.equal(page.url(), services);
  const remove = page.locator('[data-remove]');
  await remove.press('Enter');
  await page.locator('dialog[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({ state: 'hidden' });
  assert(await remove.evaluate(link => document.activeElement === link));
  await page.goto(receipt);
  await page.goBack();
  assert.equal(page.url(), services);
  await page.goForward();
  assert.equal(page.url(), receipt);
  // transaction.js adds aria-haspopup when it enhances the fallback link.
  const pay = page.locator('[data-open="pay"][aria-haspopup="dialog"]');
  await pay.press('Enter');
  const dialog = page.locator('dialog[open]');
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /260\.000/);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert(await pay.evaluate(link => document.activeElement === link));
  await pay.click();

  const basic = await openPage(false);
  await basic.goto(services);
  await basic.locator('[data-remove]').click();
  await basic.waitForURL(services + '/DV01/xoa');
  const invoice = () => request(customer, '/api/payments/' + id, 200);
  assert.equal((await invoice()).invoice.tong_tien, 260000);
  await basic.getByRole('button', { name: 'Xóa dịch vụ' }).click();
  await basic.waitForURL(services);
  assert.equal((await invoice()).invoice.tong_tien, 240000);
  // The first context still has the old amount open in its confirmation.
  const [stale] = await Promise.all([
    page.waitForResponse(r => r.url() === detail + '/thanh-toan' && r.request().method() === 'POST'),
    dialog.locator('button[type=submit]').click(),
  ]);
  assert.equal(stale.status(), 409);
  assert.equal((await invoice()).invoice.trang_thai_thanh_toan, 'Chua thanh toan');
  await basic.goto(receipt);
  await basic.locator('[data-open="pay"]').click();
  const confirm = basic.locator('[data-operation="pay"]');
  await confirm.locator('button[type=submit]').click();
  await basic.waitForURL(receipt);
  assert.match(await basic.textContent('main'), /Đã thanh toán/);
  const tab = await page.context().newPage();
  await tab.goto(receipt);
  assert.equal(await tab.locator('[data-open]').count(), 0);
  assert.match(await tab.textContent('main'), /Đã thanh toán/);
  await page.context().close();

  const { rows: [later] } = await db.query('SELECT ($1::date + 1)::text AS date', [day.date]);
  const booking = await post(customer, '/api/bookings', 201, { ...slot, date: later.date });
  const cancelPath = origin + '/dat-san/' + booking.ma_dat_san;
  await basic.goto(cancelPath);
  await basic.locator('[data-open="cancel"]').click();
  await basic.locator('[data-operation="cancel"] button[type=submit]').click();
  await basic.waitForURL(cancelPath);
  assert.match(await basic.textContent('main'), /Không cần thanh toán/);
  const result = await request(customer, '/api/bookings/' + booking.ma_dat_san, 200);
  assert.equal(result.trang_thai_dat, 'Da huy');
  assert.equal(result.tong_tien, 0);
  await basic.context().close();
  console.log('PASS two contexts, obsolete payment, navigation, no-script payment and cancellation');
  console.log('PASS browser duplicate protection, keyboard totals, dialog Escape and no-script confirmation');
}

async function browserBaseline(sessions, slot, post) {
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
      const widths = role === 'customer' ? [320,390,768,820,1023,1024,1440] : [320,390,768,1440];
      for (const width of widths) {
        await page.setViewportSize({width,height:900});
        const response = await page.goto(origin+route);
        assert.equal(response.status(),200);
        assert.equal(page.url(),origin+route);
        if (role === 'customer') {
          // A broken year or a detached currency sign does not cause page overflow.
          const historyLayout = await page.evaluate(async () => {
            await document.fonts.ready;
            const dates = document.querySelectorAll('.fb-history-table time');
            const fragments = document.querySelectorAll('.fb-history-date, .fb-history-time, .fb-history-amount');
            const split = [...fragments].filter(element => {
              const range = document.createRange();
              range.selectNodeContents(element);
              const rects = [...range.getClientRects()];
              return rects.length === 0 || rects.some(rect => rect.top >= rects[0].bottom);
            });
            return {
              hasRows: dates.length > 0 && fragments.length >= dates.length * 2,
              overflow: document.documentElement.scrollWidth > innerWidth,
              split: split.map(element => element.textContent),
            };
          });
          assert.deepEqual(historyLayout, { hasRows: true, overflow: false, split: [] }, 'history at ' + width);
        }
        const file = role+'-'+width+'.png';
        await page.screenshot({path:path.join(out,file),fullPage:true});
        records.push({role,route,width,status:response.status(),file});
        fs.writeFileSync(path.join(out,'routes.json'),JSON.stringify(records,null,2));
      }
      await context.close();
    }
    await browserCheckout(browser, sessions, slot, post);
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

// Follow the server-rendered flow without scripts or automatic redirects.
function sendForm(customer, path, fields) {
  return fetch(origin + path, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000),
    headers: { cookie: customer.cookie },
    body: new URLSearchParams({ _csrf: customer.token, ...fields }),
  });
}

async function submitForm(customer, path, fields, status) {
  const response = await sendForm(customer, path, fields);
  const html = await response.text();
  assert.equal(response.status, status, path + ' expected ' + status + ', got ' + response.status);
  return status === 302 ? response.headers.get('location') : html;
}

async function verifyCheckout(customer, other, slot) {
  const prepare = '/dat-san/tao?' + new URLSearchParams(slot);
  const page = await request(customer, prepare, 200);
  assert.match(page, /Kiểm tra yêu cầu đặt sân/);
  assert.match(page, /Chưa giữ chỗ · Chưa thu tiền/);
  assert.match(page, /Gửi yêu cầu đặt sân/);
  assert.match(page, /240\.000/);
  for (const invalid of [{ date: 'not-a-date' }, { slotId: 'NOT_A_SLOT' }]) {
    const url = '/dat-san/tao?' + new URLSearchParams({ ...slot, ...invalid });
    const recovery = await request(customer, url, 400);
    assert.match(recovery, /Chọn ca khác/);
    assert.doesNotMatch(recovery, /action="\/dat-san"/);
  }
  await request(other, prepare, 200);
  const destination = await submitForm(customer, '/dat-san', slot, 302);
  assert.match(destination, /^\/dat-san\/DS\d+$/);
  const id = destination.split('/').pop();
  const success = await request(customer, destination, 200);
  assert(success.includes('Đã gửi yêu cầu ' + id + '. Đang chờ chủ sân xác nhận.'));
  assert.doesNotMatch(success, /Chưa giữ chỗ/);
  assert.doesNotMatch(success, /data-open="pay"/);
  await request(customer, destination + '/thanh-toan', 409);
  assert.doesNotMatch(await request(customer, destination, 200), /Đã gửi yêu cầu/);
  for (const conflict of [
    await submitForm(other, '/dat-san', slot, 409),
    await submitForm(customer, '/dat-san', slot, 409),
    await request(customer, prepare, 409),
  ]) {
    assert.match(conflict, /Ca này vừa có người đặt\. Yêu cầu chưa được tạo\./);
    assert.match(conflict, /Chọn ca khác/);
    assert.match(conflict, /#lich-trong/);
    assert.doesNotMatch(conflict, /action="\/dat-san"|Gửi yêu cầu đặt sân/);
  }
  const result = await db.query(
    "SELECT d.ma_dat_san, d.trang_thai_dat, t.trang_thai_thanh_toan FROM dat_san d " +
    "LEFT JOIN thanh_toan t USING (ma_dat_san) WHERE ma_san=$1 AND ngay_dat=$2 AND ma_khung_gio=$3",
    [slot.pitchId, slot.date, slot.slotId]);
  assert.deepEqual(result.rows, [{
    ma_dat_san: id, trang_thai_dat: 'Cho xac nhan', trang_thai_thanh_toan: 'Chua thanh toan',
  }]);
  console.log('PASS checkout preparation, PRG, duplicate and competing requests, unavailable slot recovery');
  return id;
}

async function verifyReadOnlyServices(customer, id) {
  const page = await request(customer, '/dat-san/' + id + '/dich-vu', 200);
  assert.doesNotMatch(page, /name="quantity"|Thêm vào đơn|\/dich-vu\/[^"]+\/xoa/);
}

async function verifyInvoiceStates(customer, id, post) {
  const url = '/api/payments/' + id;
  const history = () => request(customer, '/lich-su-dat-san?q=' + id, 200);
  const service = { serviceId: 'DV01', quantity: 1 };
  await db.query('UPDATE dat_san SET trang_thai_dat=NULL WHERE ma_dat_san=$1', [id]);
  assert.match(await history(), /Không xác định/);
  await verifyReadOnlyServices(customer, id);
  assert.doesNotMatch(await request(customer, '/dat-san/' + id + '/hoa-don', 200), /data-open="(pay|cancel)"/);
  await post(customer, url + '/services', 409, service);
  await db.query("UPDATE dat_san SET trang_thai_dat='Da xac nhan' WHERE ma_dat_san=$1", [id]);
  await db.query('UPDATE thanh_toan SET tong_tien=NULL WHERE ma_dat_san=$1', [id]);
  await verifyReadOnlyServices(customer, id);
  await post(customer, url + '/services', 409, service);
  await post(customer, url + '/services/DV01/remove', 409);
  await post(customer, url + '/pay', 409);
  await post(customer, '/api/bookings/' + id + '/cancel', 409);
  assert.equal((await request(customer, url, 200)).invoice.tong_tien, null);
  assert.match(await history(), /Cần kiểm tra/);
  await db.query('UPDATE thanh_toan SET tong_tien=tong_tien_san+tong_tien_dich_vu WHERE ma_dat_san=$1', [id]);
  await db.query('UPDATE thanh_toan SET trang_thai_thanh_toan=NULL WHERE ma_dat_san=$1', [id]);
  await verifyReadOnlyServices(customer, id);
  const unknown = await request(customer, url, 200);
  assert.equal(unknown.invoice.paymentStatus.key, 'unknown');
  assert.match(await history(), /Cần kiểm tra/);
  assert.equal(unknown.actionState.canPay, false);
  assert.equal(unknown.actionState.canEditServices, false);
  const page = await request(customer, '/dat-san/' + id + '/hoa-don', 200);
  assert.match(page, /Không xác định được trạng thái thanh toán/);
  assert.doesNotMatch(page, /action="[^"]+\/thanh-toan"/);
  assert.doesNotMatch(page, /data-open="(pay|cancel)"/);
  for (const status of [409, 404]) {
    if (status === 404) {
      await db.query('DELETE FROM thanh_toan WHERE ma_dat_san=$1', [id]);
      assert.match(await history(), /Chưa có hóa đơn/);
      await request(customer, url, 404);
      await request(customer, '/dat-san/' + id + '/hoa-don', 404);
      await request(customer, '/dat-san/' + id + '/dich-vu', 404);
      const detail = await request(customer, '/dat-san/' + id, 200);
      assert.match(detail, /Không tìm thấy hóa đơn/);
      assert.doesNotMatch(detail, /href="[^"]+\/hoa-don"/);
    }
    await post(customer, url + '/services', status, service);
    await post(customer, url + '/services/DV01/remove', status);
    await post(customer, url + '/pay', status);
    await post(customer, '/api/bookings/' + id + '/cancel', 409);
    const booking = await request(customer, '/api/bookings/' + id, 200);
    assert.equal(booking.canCancel, false);
    assert.equal(booking.trang_thai_thanh_toan, null);
    assert.equal(Boolean(booking.ma_thanh_toan), status === 409);
    if (status === 404) assert.equal(booking.tong_tien, null);
    assert.equal(booking.so_loai_dich_vu, 0);
  }
}

async function verifyServiceForms(customer, id, setPrice) {
  const path = '/dat-san/' + id + '/dich-vu';
  const remove = path + '/DV01/xoa';
  const snapshot = async () => (await db.query(
    'SELECT tong_tien, tong_tien_dich_vu, (SELECT count(*)::int FROM chi_tiet_dich_vu WHERE ma_dat_san=$1) AS lines ' +
    'FROM thanh_toan WHERE ma_dat_san=$1', [id])).rows[0];
  const empty = { tong_tien: '240000.00', tong_tien_dich_vu: '0.00', lines: 0 };
  const catalog = async () => {
    const page = await request(customer, path, 200);
    assert.match(page, /Dịch vụ tại sân/);
    assert.match(page, /Tổng hiện tại/);
    const prices = page.match(/name="expectedPrices"\s+value="([^"]+)"/);
    assert(prices, 'service form must carry the catalog shown to this customer');
    return prices[1].replace(/&#34;|&quot;/g, '"');
  };
  const water = { serviceId: 'DV01', expectedPrices: await catalog(), expectedTotal: '240000' };
  const adjust = delta => db.query('UPDATE thanh_toan SET tong_tien=tong_tien+$2 WHERE ma_dat_san=$1', [id, delta]);
  await adjust(1);
  try {
    await verifyReadOnlyServices(customer, id);
    await submitForm(customer, path, { ...water, expectedTotal: '240001', quantity: '1' }, 409);
    assert.equal((await snapshot()).lines, 0);
  } finally {
    await adjust(-1);
  }
  const error = await submitForm(customer, path, { ...water, quantity: '1e1' }, 422);
  assert.match(error, /Nhập số nguyên từ 1 đến 20\./);
  assert.deepEqual(await snapshot(), empty);
  assert.equal(await submitForm(customer, path, { ...water, quantity: '20' }, 302), path);
  const extra = { ...water, expectedTotal: '440000', quantity: '1' };
  const oldVersion = (await request(customer, remove, 200)).match(/name="expectedVersion" value="(\d+)"/)[1];
  const oldRemoval = { expectedVersion: oldVersion, confirmed: '1', expectedQuantity: '20', expectedAmount: '200000', expectedTotal: '440000' };
  try {
    await setPrice(12000);
    await submitForm(customer, path, extra, 409);
    assert.deepEqual(await snapshot(), { tong_tien: '440000.00', tong_tien_dich_vu: '200000.00', lines: 1 });
    const retry = { ...extra, expectedPrices: await catalog() };
    assert.equal(await submitForm(customer, path, retry, 302), path);
    await submitForm(customer, path, retry, 409);
  } finally {
    await setPrice(10000);
  }
  const page = await request(customer, path, 200);
  assert.match(page, /20 × 10\.000/);
  assert.match(page, /1 × 12\.000/);
  assert.match(page, /212\.000/);
  assert.equal(page.match(/href="[^"]+\/DV01\/xoa"/g)?.length, 1);
  await submitForm(customer, remove, oldRemoval, 409);
  const confirm = await request(customer, remove, 200);
  assert.match(confirm, /21/);
  assert.match(confirm, /212\.000/);
  assert.match(confirm, /Giữ lại/);
  assert.match(confirm, /Xóa dịch vụ/);
  const fields = { expectedVersion: confirm.match(/name="expectedVersion" value="(\d+)"/)[1], expectedQuantity: '21', expectedAmount: '212000', expectedTotal: '452000' };
  await submitForm(customer, remove, fields, 409);
  assert.deepEqual(await snapshot(), { tong_tien: '452000.00', tong_tien_dich_vu: '212000.00', lines: 2 });
  for (const route of ['/lich-su-dat-san?q=' + id, '/dat-san/' + id, '/dat-san/' + id + '/hoa-don']) {
    assert.match(await request(customer, route, 200), /452\.000\s*₫/u);
  }
  assert.equal(await submitForm(customer, remove, { ...fields, confirmed: '1' }, 302), path);
  assert.deepEqual(await snapshot(), empty);
  console.log('PASS service forms without JS, stale preview and removal, exact two-rate 212000 deduction');
}

async function verifyPrices(customer, id, post) {
  const url = '/api/payments/' + id;
  const invoicePage = () => request(customer, '/dat-san/' + id + '/hoa-don', 200);
  const add = (serviceId, quantity, status = 200) =>
    post(customer, url + '/services', status, { serviceId, quantity, don_gia: 1, price: 1 });
  const remove = serviceId => post(customer, url + '/services/' + serviceId + '/remove', 200);
  for (const quantity of [undefined, null, true, [1], {}, '', '1x', '1e1', 1.5, 0, 21]) {
    await add('DV01', quantity, 422);
  }
  await post(customer, '/dat-san/' + id + '/dich-vu', 302, { serviceId: 'DV01', quantity: '2.5' });
  const initial = await request(customer, url, 200);
  assert.deepEqual(initial.selectedServices, []);
  assert.equal(initial.invoice.tong_tien_san, 240000);
  await add('DV01', '4');
  assert.equal((await add('DV05', 1)).invoice.tong_tien, 310000);
  assert.match(await invoicePage(), /Tổng thanh toán<\/span><strong>310\.000/);
  assert.equal((await add('DV01', 2)).invoice.tong_tien, 330000);
  assert.match(await invoicePage(), /Tổng thanh toán<\/span><strong>330\.000/);
  assert.equal((await add('DV03', 1)).invoice.tong_tien, 350000);
  assert.match(await invoicePage(), /Tổng thanh toán<\/span><strong>350\.000/);
  await remove('DV01');
  await remove('DV05');
  await remove('DV03');

  const setPrice = value => db.query("UPDATE dich_vu SET don_gia=$1 WHERE ma_dich_vu='DV01'", [value]);
  await add('DV01', 20);
  try {
    await setPrice(12000);
    const changed = await add('DV01', 1);
    assert.equal(changed.invoice.tong_tien_dich_vu, 212000);
    assert.deepEqual(changed.selectedServices.map(s => [s.so_luong, s.don_gia, s.thanh_tien]),
      [[20, 10000, 200000], [1, 12000, 12000]]);
    const page = await invoicePage();
    assert.match(page, /Tiền dịch vụ<\/span><strong>212\.000/);
    assert.match(page, /Tổng thanh toán<\/span><strong>452\.000/);
    assert.match(page, /20 × 10\.000/);
    assert.match(page, /1 × 12\.000/);
    assert.equal(page.match(/\/dich-vu\/DV01\/xoa/g)?.length, 1);
    assert.match(page, /aria-label="Xóa dịch vụ Nước suối"[^>]*>Xóa dịch vụ/);
    assert.match(page, /2 mức giá/);
    assert.match(await request(customer, '/dat-san/' + id, 200), /Dịch vụ \(1 loại\)/);
    await setPrice(14000);
    await add('DV01', 1);
  } finally {
    await setPrice(10000);
  }
  const repeated = await add('DV01', 1);
  assert.deepEqual(repeated.selectedServices.map(s => s.so_luong), [21, 1, 1]);
  assert.equal(repeated.invoice.tong_tien_dich_vu, 236000);
  assert.equal((await request(customer, '/api/bookings/' + id, 200)).so_loai_dich_vu, 1);
  const cleared = await remove('DV01');
  assert.deepEqual(cleared.selectedServices, []);
  assert.equal(cleared.invoice.tong_tien, 240000);
  await post(customer, url + '/services/DV01/remove', 404);
  await verifyServiceForms(customer, id, setPrice);
}

async function readReview(customer, path) {
  const html = await request(customer, path + '?source=invoice', 200);
  const expectedTotal = html.match(/name="expectedTotal"\s+value="([^"]+)"/)[1];
  const expectedVersion = html.match(/name="expectedVersion"\s+value="(\d+)"/)[1];
  assert.equal(Number(expectedTotal), 240000);
  return { confirmed: '1', source: 'invoice', expectedTotal, expectedVersion };
}

async function verifyDuplicate(customer, path, fields, destination) {
  const responses = await Promise.all([sendForm(customer, path, fields), sendForm(customer, path, fields)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [302, 409]);
  assert.equal(responses.find(r => r.status === 302).headers.get('location'), destination);
  await Promise.all(responses.map(r => r.text()));
}

async function verifyPaymentReview(customer, id) {
  const detail = '/dat-san/' + id;
  const pay = detail + '/thanh-toan';
  const fields = await readReview(customer, pay);
  await verifyDuplicate(customer, pay, fields, detail + '/hoa-don');
  await submitForm(customer, detail + '/huy', fields, 409);
  const result = await request(customer, '/api/payments/' + id, 200);
  assert.equal(result.invoice.trang_thai_thanh_toan, 'Da thanh toan');
  assert.equal(result.invoice.tong_tien, 240000);
  console.log('PASS duplicate web payment, cancellation after payment');
}

async function verifyExpiredCancellation(customer, id) {
  const cancel = '/dat-san/' + id + '/huy';
  const fields = await readReview(customer, cancel);
  await db.query("UPDATE dat_san SET ngay_dat=DATE '2000-01-01' WHERE ma_dat_san=$1", [id]);
  await request(customer, cancel, 409);
  await submitForm(customer, cancel, fields, 409);
  const booking = await request(customer, '/api/bookings/' + id, 200);
  assert.equal(booking.trang_thai_dat, 'Da xac nhan');
  assert.equal(booking.canCancel, false);
}

async function verifyReviews(customer, id, post) {
  const detail = '/dat-san/' + id;
  const services = '/api/payments/' + id + '/services';
  const pay = detail + '/thanh-toan';
  const cancel = detail + '/huy';
  const fields = await readReview(customer, pay);
  assert.deepEqual(await readReview(customer, cancel), fields);
  for (const path of [pay, cancel]) {
    await submitForm(customer, path, { ...fields, _csrf: '' }, 403);
    await submitForm(customer, path, { ...fields, confirmed: '' }, 409);
    await submitForm(customer, path, { ...fields, expectedTotal: '1' }, 409);
  }
  await post(customer, services, 200, { serviceId: 'DV01', quantity: 1 });
  for (const path of [pay, cancel]) await submitForm(customer, path, fields, 409);
  await post(customer, services + '/DV01/remove', 200);
  // Restoring the same amount must not revalidate an obsolete review.
  for (const path of [pay, cancel]) await submitForm(customer, path, fields, 409);
  const current = await readReview(customer, cancel);
  assert.notEqual(current.expectedVersion, fields.expectedVersion);
  await verifyDuplicate(customer, cancel, current, detail + '/hoa-don');
  await submitForm(customer, pay, current, 409);
  const cancelled = await request(customer, '/api/bookings/' + id, 200);
  assert.equal(cancelled.trang_thai_dat, 'Da huy');
  assert.equal(cancelled.tong_tien, 0);
  assert.notEqual(cancelled.trang_thai_thanh_toan, 'Da thanh toan');
  console.log('PASS stale payment and cancellation, same-total changes, duplicate cancellation');
}

async function verifyRemovalRace(customer, id, post, cancel = false) {
  const url = '/api/payments/' + id;
  await post(customer, url + '/services', 200, { serviceId: 'DV01', quantity: 1 });
  let removal;
  await db.withTransaction(async client => {
    const action = cancel ? 'fn_huy_don_dat_san' : 'fn_thanh_toan_hoa_don';
    const { rows: [holder] } = await client.query(
      'SELECT pg_backend_pid() AS pid, ' + action + '($1) AS result', [id]);
    assert.equal(holder.result, cancel ? 'Huy don dat san thanh cong' : 'Thanh toan hoa don thanh cong');
    removal = post(customer, url + '/services/DV01/remove', 409);
    removal.catch(() => {});
    for (let i = 0; i < 100; i++) {
      const blocker = await db.query(
        'SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [holder.pid]);
      if (blocker.rowCount) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.fail('HTTP service removal did not wait for ' + action);
  });
  await removal;
  const result = await request(customer, url, 200);
  if (cancel) assert.equal(result.invoice.trang_thai_dat, 'Da huy');
  else assert.equal(result.invoice.trang_thai_thanh_toan, 'Da thanh toan');
  assert.equal(result.invoice.tong_tien_dich_vu, cancel ? 0 : 10000);
  assert.equal(result.invoice.tong_tien, cancel ? 0 : 250000);
  assert.equal(result.selectedServices.length, 1);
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
    AND sb.gia_thue=200000 AND kg.la_gio_diem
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
  for (const [url, actor, forbidden] of [['/admin/thong-ke', admin, owner], ['/chu-san/bao-cao', owner, admin]]) {
    await request({}, url, 302);
    await request(customer, url, 403);
    await request(forbidden, url, 403);
    await request(actor, url + '?ownerId=CS01', 400);
    await request(actor, url + '?from=2026-02-29', 400);
    await request(actor, url + '?from=2026-01-01&from=2026-02-01', 400);
    const html = await request(actor, url + '?detail=cancelled', 200);
    assert.match(html, /id="records"/);
    assert.match(html, /id="cancellation"/);
    assert.equal(html.includes('id="customers"'), actor === admin);
    const paid = await request(actor, url + '?basis=paid', 200);
    assert.doesNotMatch(paid, /id="cancellation"/);
    if (actor === admin) assert.match(paid, /class="an-warning"/);
    await request(actor, url + '?from=2024-01-01&to=2026-12-31', 200);
    await request(actor, url + '?from=2024-01-01&to=2027-01-01', 400);
    await request(actor, url + '?to=2026-06-30', 200);
  }
  for (const route of ['dashboard', 'statistics', 'bookings', 'invoices']) {
    const url = '/api/admin/' + route;
    await request({}, url, 401);
    await request(customer, url, 403);
    await request(owner, url, 403);
    const result = await request(admin, url, 200);
    if (route === 'statistics') {
      assert.deepEqual(Object.keys(result).sort(), [
        'areas', 'cancellation', 'monthly', 'pitches', 'segmentCounts', 'services', 'topCustomers',
      ]);
      assert.deepEqual(Object.keys(result.cancellation).sort(), ['cancelled', 'rate', 'total']);
      assert.equal(typeof result.cancellation.rate, 'number');
      assert(result.monthly.length && result.topCustomers.length);
      for (const row of result.monthly) {
        assert.match(row.thang, /^\d{4}-\d\d-01$/);
        assert.equal(typeof row.so_luot_dat, 'string');
        assert.equal(typeof row.tong_doanh_thu, 'number');
      }
      for (const row of result.topCustomers) {
        assert.deepEqual(Object.keys(row).sort(), ['ho_va_ten', 'ma_khach_hang', 'tong_chi_tieu', 'xep_hang']);
        assert.equal(typeof row.xep_hang, 'string');
        assert.equal(typeof row.tong_chi_tieu, 'number');
      }
    } else if (route === 'dashboard') {
      assert.deepEqual(Object.keys(result).sort(), [
        'recentBookings', 'recentPayments', 'revenueAreas', 'review', 'roleCounts', 'stats',
      ]);
    } else {
      assert(Array.isArray(result[route]));
      assert.equal(typeof result.pagination.totalItems, 'number');
    }
  }
  console.log('PASS admin reporting API shapes, anonymous and cross-role denial');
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
  const first = await verifyCheckout(customer, other, slot);
  await post(customer,'/api/bookings',409,slot);
  await request(other,'/api/bookings/'+first,404);
  await post(other,'/api/bookings/'+first+'/cancel',404);
  await post(customer,'/api/bookings/'+first+'/cancel',200);
  await verifyReadOnlyServices(customer, first);
  await post(customer,'/api/payments/'+first+'/pay',409);
  await post(customer,'/api/payments/'+first+'/services/DV01/remove',409);
  const second = await book();
  assert.notEqual(first,second);
  const pay = '/api/payments/'+second+'/pay';
  await request(other,'/api/payments/'+second,404);
  await post(customer,pay,409);
  await verifyReadOnlyServices(customer, second);
  await post(customer,'/api/payments/'+second+'/services',409,{serviceId:'DV01',quantity:1});
  await post(customer,'/api/payments/'+second+'/services/DV01/remove',409);
  await post(owner,'/api/owners/bookings/'+second+'/confirm',200);
  const detail = '/dat-san/' + second;
  const history = await request(customer, '/lich-su-dat-san', 200);
  assert(history.includes('href="' + detail));
  assert(!history.includes('href="' + detail + '/huy'));
  assert(!history.includes('action="' + detail + '/huy'));
  const bookingDetail = await request(customer, detail, 200);
  assert(bookingDetail.includes('href="' + detail + '/huy'));
  const filters = '?time=upcoming&status=confirmed&payment=unpaid&q=' + second;
  const historyPath = '/lich-su-dat-san' + filters;
  const filtered = await request(customer, historyPath, 200);
  assert(filtered.includes('href="' + detail + filters.replaceAll('&', '&amp;') + '"'));
  assert(!(await request(other, historyPath, 200)).includes('href="' + detail));
  const fromHistory = await request(customer, detail + filters, 200);
  assert(fromHistory.includes('href="' + historyPath.replaceAll('&', '&amp;') + '"'));
  const fields = await readReview(customer, detail + '/thanh-toan');
  for (const [actor, status] of [[other, 404], [owner, 403], [admin, 403]]) {
    for (const suffix of ['', '/hoa-don', '/thanh-toan', '/huy']) {
      await request(actor, detail + suffix + '?source=invoice', status);
    }
    for (const suffix of ['/thanh-toan', '/huy']) {
      await submitForm(actor, detail + suffix, fields, status);
    }
    await request(actor, '/dat-san/' + second + '/dich-vu', status);
    await post(actor,'/api/payments/'+second+'/services',status,{serviceId:'DV01',quantity:1});
    await post(actor,'/api/payments/'+second+'/services/DV01/remove',status);
    await post(actor,pay,status);
  }
  await verifyPrices(customer, second, post);
  await post(customer,pay,200);
  for (const suffix of ['/thanh-toan', '/huy']) {
    await request(customer, detail + suffix, 409);
    await submitForm(customer, detail + suffix, fields, 409);
  }
  await verifyReadOnlyServices(customer, second);
  await post(customer,'/api/payments/'+second+'/services',409,{serviceId:'DV01',quantity:1});
  await post(customer,pay,409);
  await post(customer,'/api/bookings/'+second+'/cancel',409);
  const paid = await db.query('SELECT trang_thai_thanh_toan FROM thanh_toan WHERE ma_dat_san=$1',[second]);
  assert.equal(paid.rows[0].trang_thai_thanh_toan,'Da thanh toan');
  for (const [offset, verify] of [
    [1, verifyPaymentReview], [2, verifyExpiredCancellation],
    [4, verifyInvoiceStates], [5, verifyRemovalRace],
    [9, (...args) => verifyRemovalRace(...args, true)], [10, verifyReviews],
  ]) {
    const { rows: [day] } = await db.query('SELECT ($1::date + $2::integer)::text AS date', [slot.date, offset]);
    const { ma_dat_san: id } = await post(customer, '/api/bookings', 201, { ...slot, date: day.date });
    await post(owner, '/api/owners/bookings/' + id + '/confirm', 200);
    await verify(customer, id, post);
  }
  // Check that a positive sub-unit price survives peak calculation and display.
  const price = value => db.query('UPDATE san_bong SET gia_thue=$1 WHERE ma_san=$2', [value, slot.pitchId]);
  try {
    await price('0.40');
    const { rows: [day] } = await db.query('SELECT ($1::date + 6)::text AS date', [slot.date]);
    const { ma_dat_san: id } = await post(customer, '/api/bookings', 201, { ...slot, date: day.date });
    const data = await request(customer, '/api/payments/' + id, 200);
    assert.equal(data.invoice.tong_tien, 0.48);
    assert.match(await request(customer, '/dat-san/' + id + '/hoa-don', 200), /0,48/);
  } finally {
    await price(200000);
  }
  if (process.argv.includes('--browser')) await browserBaseline({customer,owner,admin}, slot, post);
  const { rows: [future] } = await db.query('SELECT ($1::date + 11)::text AS date', [slot.date]);
  const { ma_dat_san: pending } = await post(customer, '/api/bookings', 201, { ...slot, date: future.date });
  await post(owner, '/api/owners/bookings/' + pending + '/confirm', 200);
  const review = '/dat-san/' + pending + '/thanh-toan';
  const reviewed = await readReview(customer, review);
  const stale = { ...customer };
  await post(customer,'/dang-xuat',302);
  const expired = await submitForm(stale, review, reviewed, 403);
  assert.match(expired, /<main id="main-content"/);
  assert.match(expired, /Đăng nhập và kiểm tra lịch đặt/);
  assert.doesNotMatch(expired, /ReferenceError/);
  await request({ ...stale }, review, 302);
  const unpaid = await db.query('SELECT trang_thai_thanh_toan FROM thanh_toan WHERE ma_dat_san=$1', [pending]);
  assert.equal(unpaid.rows[0].trang_thai_thanh_toan, 'Chua thanh toan');
  await request(stale,'/api/auth/me',401);
  await request(stale,'/dat-san/' + second + '/dich-vu',302);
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
