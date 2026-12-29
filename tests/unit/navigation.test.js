const test = require('node:test');
const assert = require('node:assert/strict');
const ejs = require('ejs');

test('header renders only the signed-in role destination and one protected logout', async () => {
  const routes = { 'Khach hang': '/lich-su-dat-san', 'Chu san': '/chu-san', Admin: '/admin' };
  for (const role of [null, ...Object.keys(routes)]) {
    const html = await ejs.renderFile('views/partials/header.ejs', {
      currentUser: role && { role, fullName: 'Nguyễn <An>' },
      currentPath: routes[role] || '/',
      csrfToken: 'test-token',
    });
    for (const route of Object.values(routes)) {
      assert.equal(html.includes('href="' + route + '"'), route === routes[role]);
    }
    assert.equal(html.match(/aria-current="page"/g)?.length, 1);
    assert.equal(html.includes('href="/dang-nhap"'), !role);
    assert.equal(html.includes('href="/dang-ky"'), !role);
    assert.equal(html.includes('href="/tai-khoan"'), !!role);
    assert.equal((html.match(/action="\/dang-xuat" method="post"/g) || []).length, role ? 1 : 0);
    if (role) {
      assert.match(html, /name="_csrf" value="test-token"/);
      assert.match(html, /Nguyễn &lt;An&gt;/);
    }
  }
});

test('homepage serves a high priority hero before the existing GET search', async () => {
  const html = await ejs.renderFile('views/home/index.ejs', {
    areas: [], pitchTypes: [], stats: {}, featuredPitches: [],
  });
  assert.match(html, /<picture>[\s\S]*mobile-480\.webp[\s\S]*fetchpriority="high"[\s\S]*<\/picture>[\s\S]*action="\/san-bong" method="get"/);
  assert.match(html, /<h1[^>]*>Chọn đúng sân\.\s*<span>Ra sân đúng giờ\.<\/span><\/h1>/);
  assert.match(html, /name="area"/);
  assert.match(html, /name="type"/);
});
