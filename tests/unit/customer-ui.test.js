const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ejs = require('ejs');
const { historyContext } = require('../../src/utils/customerHistory');

const user = {
  fullName: 'Nguyễn <An> Bình', username: 'an', customerId: 'KH01', accountId: 'TK01',
  role: 'Khach hang', roleLabel: 'Khách hàng', status: 'Hoat dong',
};
const render = (page, data) => ejs.renderFile(path.join(__dirname, '../../views', page + '.ejs'), {
  user, csrfToken: 'csrf-test', currentPath: '/tai-khoan', ...data,
});

test('customer disclosure escapes the full name and keeps logout protected', async () => {
  const html = await render('partials/header', { currentUser: user });
  assert.match(html, />&lt;An&gt; Bình<\/span>/);
  assert.match(html, />Nguyễn &lt;An&gt; Bình<\/strong>/);
  assert.match(html, /action="\/dang-xuat" method="post"/);
  assert.match(html, /name="_csrf" value="csrf-test"/);
  assert.doesNotMatch(html, /href="\/dang-xuat"/);
});

test('profile edit submits only contact data and version with CSRF, status fails closed', async () => {
  const html = await render('auth/profile', {
    section: 'edit', formData: { ...user, profileVersion: 'version' },
    errors: { phone: 'Số không hợp lệ.' },
  });
  assert.deepEqual([...html.matchAll(/<input[^>]*name="([^"]+)"/g)].map(m => m[1]),
    ['_csrf', 'profileVersion', 'fullName', 'phone']);
  assert.match(html, /aria-describedby="phone-error"/);
  assert.match(html, /id="phone-error"/);
  const readOnly = await render('auth/profile', { section: 'profile', user: { ...user, status: null } });
  assert.doesNotMatch(readOnly, /Đang hoạt động|Chỉnh sửa/);
});

test('password fields keep hints and errors without exposing submitted values', async () => {
  const html = await render('auth/profile', {
    section: 'security', errors: { newPassword: 'Quá ngắn.' },
    formData: { currentPassword: 'never-render', newPassword: 'never-render', confirmPassword: 'never-render' },
  });
  assert.doesNotMatch(html, /never-render/);
  assert.equal(html.match(/type="password"/g).length, 3);
  assert.equal(html.match(/autocomplete="new-password"/g).length, 2);
  assert.match(html, /autocomplete="current-password"/);
  assert.match(html, /aria-describedby="newPassword-hint newPassword-error"/);
});

test('history exposes expired requests and missing invoices without financial actions', async () => {
  const html = await render('booking/history', {
    ...historyContext({ q: 'A&B' }), featured: null, pagination: { totalItems: 1, totalPages: 1 },
    bookings: [{ timeKey: 'expired', bookingStatus: { label: 'Chờ xác nhận', key: 'pending' },
      ten_san: 'A&B', ma_dat_san: 'DS1', timeLabel: '12:00 - 13:00', detailUrl: '/dat-san/DS1?q=A%26B' }],
    formatMoney: () => assert.fail('missing invoice'),
  });
  assert.match(html, /Đã qua giờ bắt đầu/);
  assert.match(html, /Chưa có hóa đơn/);
  assert.match(html, /A&amp;B/);
  assert.match(html, /href="\/dat-san\/DS1\?q=A%26B"/);
  assert.doesNotMatch(html, /\/huy|method="post"/);
});
