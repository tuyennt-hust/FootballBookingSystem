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

test('management assets stay out of public, customer and admin layouts', async () => {
  for (const [url, role] of [['/', 'Chu san'], ['/tai-khoan', 'Khach hang'], ['/admin', 'Admin']]) {
    assert.doesNotMatch(await render(url, role), /management\.css|owner-bookings\.js/);
  }
});
