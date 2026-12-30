const test = require('node:test');
const assert = require('node:assert/strict');
const ejs = require('ejs');
const service = require('../../src/services/pitchService');
const controller = require('../../src/controllers/pitchController');
const repository = require('../../src/repositories/pitchRepository');
const formatMoney = require('../../src/utils/formatMoney');

const pitch = { ma_san: 'S01', ten_san: 'Sân Đỏ', loai_san: 'San 5 nguoi', ma_khu_vuc: 'KV01',
  gia_thue: '200000', dia_chi: 'Đường A', quan_huyen: 'Đống Đa' };
const now = new Date(2028, 1, 28, 10);
function fixture(t) {
  t.mock.method(repository, 'findDemoIdentities', async () => []);
  t.mock.method(repository, 'findPublicById', async () => pitch);
  t.mock.method(repository, 'findRelated', async () => []);
  return t.mock.method(repository, 'findAvailability', async () => [
    { ma_khung_gio: 'A', gio_bat_dau: '10:00', gio_ket_thuc: '12:00', con_trong: true, gia_ca: 200000 },
    { ma_khung_gio: 'B', gio_bat_dau: '14:00', gio_ket_thuc: '16:00', con_trong: false, gia_ca: 200000 },
    { ma_khung_gio: 'C', gio_bat_dau: '16:00', gio_ket_thuc: '18:00', con_trong: true, gia_ca: 240000, la_gio_diem: true },
  ]);
}

test('calendar shortcuts follow server midnight, leap day, cutoff and inclusive booking range', async t => {
  fixture(t);
  const detail = (date, clock = now) => service.getPublicPitchDetail('S01', { date }, clock);
  assert.equal((await detail()).tomorrow, '2028-02-29');
  assert.equal((await detail('2028-02-29')).nextDate, '2028-03-01');
  assert.equal((await detail('2028-03-29')).nextDate, null);
  assert.equal((await detail(null, new Date(2027, 11, 31, 19, 59))).selectedDate, '2027-12-31');
  assert.equal((await detail(null, new Date(2027, 11, 31, 20))).selectedDate, '2028-01-01');
  assert.equal((await detail(null, new Date(2028, 0, 1, 0))).minDate, '2028-01-01');
  for (const date of ['2028-02-30', '2028-03-30', '2028-02-27']) await assert.rejects(detail(date), { status: 400 });
});

test('detail carries only listing parameters and uses a fixed return path', async t => {
  fixture(t);
  const data = await service.getPublicPitchDetail('S01', {
    q: 'Đỏ  & X', area: 'KV01', sort: 'price_desc', page: '2', type: 'San 5 nguoi', next: '//bad.example',
  }, now);
  const link = new URL(data.listingUrl, 'https://example.test');
  assert.equal(link.origin + link.pathname, 'https://example.test/san-bong');
  assert.deepEqual(Object.fromEntries(link.searchParams), {
    q: 'Đỏ  & X', area: 'KV01', type: 'San 5 nguoi', sort: 'price_desc', page: '2',
  });
});

test('real schedule renders only valid choices, server prices and role restrictions without scripts', async t => {
  const calls = fixture(t);
  const data = await service.getPublicPitchDetail('S01', {}, now);
  assert.equal(calls.mock.callCount(), 1);
  assert.deepEqual(data.availability.map(s => s.state), ['past', 'booked', 'available']);
  assert.equal(data.availableCount, 1);
  t.mock.method(service, 'getPublicPitchDetail', async () => data);
  async function render(currentUser) {
    let result;
    await controller.detailPage({ params: { pitchId: 'S01' }, session: { user: currentUser } }, {
      render(view, locals) {
        result = ejs.renderFile('views/' + view + '.ejs', { ...locals, currentUser, formatMoney });
      },
    }, assert.fail);
    return result;
  }
  const html = await render(null);
  assert.match(html, /Đã qua giờ/);
  assert.match(html, /Đã đặt/);
  assert.match(html, /Chưa cập nhật/);
  assert.match(html, /240\.000/);
  assert.match(html, /Chưa giữ chỗ/);
  assert.match(html, /Đăng nhập để đặt sân/);
  assert.doesNotMatch(html, /Sân cùng khu vực|\schecked\b/);
  assert.match(await render({ role: 'Khach hang', customerId: 'KH01' }), /Tiếp tục đặt sân/);
  for (const role of ['Admin', 'Chu san', 'Khach hang']) {
    assert.doesNotMatch(await render({ role }), /action="\/dat-san\/tao"/);
  }
});

test('selection rejects stale or unknown slots and ignores supplied prices', async t => {
  fixture(t);
  const select = slotId => service.getBookingSelection({ pitchId: 'S01', slotId, date: '2028-02-28', price: 1 }, now);
  assert.equal((await select('C')).slot.gia_ca, 240000);
  await assert.rejects(select('B'), { code: 'TIME_SLOT_UNAVAILABLE' });
  await assert.rejects(select('missing'), { code: 'INVALID_TIME_SLOT' });
});

test('checkout requires an explicit complete selection and restores only available slots on the same date', async t => {
  fixture(t);
  const choice = { pitchId: 'S01', slotId: 'C', date: '2028-02-28', q: 'Đỏ & X', page: '3', next: '//evil' };
  for (const date of [undefined, '', '2028-02-28extra', ['2028-02-28']]) {
    await assert.rejects(service.getBookingSelection({ ...choice, date }, now), { code: 'INVALID_BOOKING_DATE' });
  }
  const links = service.checkoutLinks(choice);
  assert.equal(links.changeUrl, '/san-bong/S01?q=%C4%90%E1%BB%8F+%26+X&page=3&date=2028-02-28&slotId=C#lich-trong');
  assert.equal(service.checkoutLinks({ pitchId: '..' }).changeUrl, '/san-bong');
  const prepared = await service.getPublicPitchDetail('S01', choice, now);
  assert.equal(prepared.selectedSlotId, 'C');
  assert.equal((await service.getPublicPitchDetail('S01', { ...choice, slotId: 'B' }, now)).selectedSlotId, null);
});
