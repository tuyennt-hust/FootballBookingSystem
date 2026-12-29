const test = require('node:test');
const assert = require('node:assert/strict');
const ejs = require('ejs');

test('homepage keeps the booking anchor and a single ordered guide after pitches', async () => {
  const html = await ejs.renderFile('views/home/index.ejs', {
    areas: [], pitchTypes: [], featuredPitches: [],
  });
  assert.match(html, /id="featured-title"[\s\S]*id="quy-trinh"[\s\S]*Đặt sân trong 3 bước/);
  const guide = html.match(/<section[^>]*id="quy-trinh"[^>]*>[\s\S]*?<\/section>/)?.[0];
  const lists = guide?.match(/<ol\b[^>]*>[\s\S]*?<\/ol>/g);
  assert.equal(lists?.length, 1);
  assert.equal(lists[0].match(/<li>/g)?.length, 3);
  assert.equal(html.match(/id="quy-trinh"/g)?.length, 1);
  assert.doesNotMatch(html, /hero-stats|home-proof|cta-card|value-grid/);
});

test('shared footer retains public links and uses the layout year', async () => {
  const html = await ejs.renderFile('views/partials/footer.ejs', { currentYear: 2032 });
  assert.match(html, /<footer[^>]+id="lien-he"/);
  assert.match(html, /© 2032 Football Booking/);
  assert.match(html, /logo-white\.svg/);
  for (const url of ['/', '/san-bong', '/#quy-trinh', '/api/health', 'https://github.com/tuyennt-hust/FootballBookingSystem']) {
    assert.ok(html.includes('href="' + url + '"'));
  }
});
