const test = require('node:test');
const assert = require('node:assert/strict');
const ejs = require('ejs');

const render = (currentPath, role) => ejs.renderFile('views/layouts/main.ejs', {
  currentPath, currentYear: 2027, currentUser: { role, fullName: '<Chủ sân>' }, title: 'Sân',
  csrfToken: 'test-only', pageDescription: '', flash: null, body: '<h1>Test</h1>',
});

test('owner shell provides one active section, escaped identity and protected logout', async () => {
  for (const section of ['', '/lich-san', '/don-dat-san', '/san-bong']) {
    const path = '/chu-san' + section;
    const html = await render(path + (section === '/san-bong' ? '/them' : ''), 'Chu san');
    assert.ok(html.includes('href="' + path + '" aria-current="page"'));
    assert.equal(html.match(/aria-current="page"/g).length, 1);
    assert.match(html, /&lt;Chủ sân&gt;/);
    assert.match(html, /action="\/dang-xuat" method="post"/);
    assert.match(html, /name="_csrf" value="test-only"/);
    assert.doesNotMatch(html, /ui-v3.css/);
  }
});

test('management assets stay out of public, customer and unauthorized layouts', async () => {
  for (const [url, role] of [['/', 'Chu san'], ['/tai-khoan', 'Khach hang'], ['/admin', 'Chu san'], ['/chu-san', 'Admin']]) {
    assert.doesNotMatch(await render(url, role), /management\.css|owner-bookings\.js/);
  }
});

test('admin navigation distinguishes seven sections and excludes owner assets', async () => {
  for (const section of ['', '/tai-khoan', '/khu-vuc', '/san-bong', '/don-dat-san', '/hoa-don', '/thong-ke']) {
    const path = '/admin' + section;
    const html = await render(path + (section === '/khu-vuc' ? '/them' : ''), 'Admin');
    assert.ok(html.includes('href="' + path + '" aria-current="page"'));
    assert.equal(html.match(/aria-current="page"/g).length, 1);
    assert.match(html, /management\.css/);
    assert.match(html, /Quản trị viên/);
    assert.doesNotMatch(html, /owner-|\/chu-san|ui-v3\.css/);
    assert.equal(html.match(/action="\/dang-xuat" method="post"/g).length, 1);
    assert.match(html, /name="_csrf" value="test-only"/);
  }
});

test('admin pagination escapes filters and retains query values across gaps', async () => {
  const html = await ejs.renderFile('views/admin/_pagination.ejs', {
    pagination: { page: 5, totalPages: 10 }, filters: { q: 'A & B', extra: 'private' }, filterKeys: ['q'],
  });
  assert.match(html, /q=A\+%26\+B&amp;page=6/);
  assert.match(html, /aria-current="page">5/);
  assert.doesNotMatch(html, /private/);
});
