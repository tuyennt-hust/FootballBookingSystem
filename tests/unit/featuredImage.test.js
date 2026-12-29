const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ejs = require('ejs');
const { demoEnabled, createFeaturedImageResolver } = require('../../src/utils/featuredImage');
const formatMoney = require('../../src/utils/formatMoney');

const { pitchTypeLabel } = require('../../src/utils/pitch');
const featuredImage = (pitch, rows, exists) => createFeaturedImageResolver(rows, exists)(pitch);

const fields = ['ma_san', 'ten_san', 'dia_chi', 'loai_san', 'gia_thue', 'trang_thai', 'ma_chu_san', 'ma_khu_vuc'];
const pitches = fs.readFileSync('database/fixtures/02_seed.sql', 'utf8').split(/\r?\n/)
  .filter(line => /^\('S\d+', '/.test(line))
  .map(line => {
    const values = line.slice(1, -2).replaceAll("'", '').split(', ');
    return Object.fromEntries(fields.map((key, i) => [key, values[i]]));
  });

test('demo venues have distinct Vietnamese names and illustrative street addresses', () => {
  for (const field of ['ten_san', 'dia_chi']) {
    assert.equal(new Set(pitches.map(p => p[field])).size, 40);
    for (const pitch of pitches) {
      assert.match(pitch[field], /[^\x00-\x7f]/);
      assert.equal(pitch[field], pitch[field].normalize('NFC'));
    }
  }
});

test('demo photography requires explicit opt-in and a local non-production database', () => {
  const local = { nodeEnv: 'development', database: { host: 'localhost' }, demoPhotos: true };
  assert.ok(demoEnabled(local));
  assert.ok(!demoEnabled({ ...local, demoPhotos: false }));
  assert.ok(!demoEnabled({ ...local, nodeEnv: 'production' }));
  assert.ok(!demoEnabled({ ...local, database: { host: 'remote' } }));
});

test('all 40 seed identities map to distinct responsive files', () => {
  assert.equal(pitches.length, 40);
  for (const pitch of pitches) {
    const { imageUrl, imageSrcset } = featuredImage(pitch, pitches);
    assert.equal(imageUrl, '/images/d3/demo/' + pitch.ma_san.toLowerCase() + '-480.webp');
    for (const width of [480, 800, 1200]) {
      const file = imageUrl.replace('480', width);
      assert.ok(imageSrcset.includes(file + ' ' + width + 'w'));
      assert.ok(fs.existsSync('public' + file));
    }
  }
});

test('missing, changed and unrelated records cannot inherit demo images', () => {
  const p = pitches[0];
  const changed = { ...p, ten_san: 'Sân khác' };
  for (const rows of [[], pitches.slice(1), [changed, ...pitches.slice(1)], [...pitches, p]]) {
    assert.equal(featuredImage(p, rows).imageUrl, '/images/pitch-5.svg');
  }
  assert.equal(featuredImage(changed, pitches).imageUrl, '/images/pitch-5.svg');
  assert.equal(featuredImage({ ...p, ma_san: '../S01', loai_san: '?' }, pitches).imageUrl, '/images/pitch-default.svg');
  for (const n of [5, 7, 11]) {
    assert.equal(featuredImage({ loai_san: 'San ' + n + ' nguoi' }).imageUrl, '/images/pitch-' + n + '.svg');
  }
});

test('a validated owner image wins without retaining demo srcset', () => {
  const url = '/uploads/pitches/123-12345678-1234-1234-1234-123456789abc.webp';
  assert.deepEqual(featuredImage({ ...pitches[0], image_url: url }, pitches, () => true), { imageUrl: url });
  assert.equal(featuredImage({ ...pitches[0], image_url: url }, [], () => false).imageUrl, '/images/pitch-5.svg');
});

test('featured card links and standard slot rate preserve real data', async () => {
  const pitch = { ...pitches[0], ...featuredImage(pitches[0], pitches), ten_san: 'Sân <A>' };
  const html = await ejs.renderFile('views/partials/featured-pitch.ejs', { pitch, formatMoney, pitchTypeLabel });
  assert.match(html, /href="\/san-bong\/S01"/);
  assert.match(html, /href="\/san-bong\?area=KV01"/);
  assert.ok(html.includes(formatMoney(200000)));
  assert.match(html, /ca thường/);
  assert.match(html, /Sân &lt;A&gt;/);
  assert.doesNotMatch(html, /undefined|null/);
});
