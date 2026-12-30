const test = require('node:test');
const assert = require('node:assert/strict');
const ejs = require('ejs');
const formatMoney = require('../../src/utils/formatMoney');
const { pitchTypeLabel, PITCH_TYPES } = require('../../src/utils/pitch');
const service = require('../../src/services/pitchService');
const repository = require('../../src/repositories/pitchRepository');
const db = require('../../src/config/database');

const pitch = { ma_san: 'S01', ten_san: 'Sân Đỏ', loai_san: PITCH_TYPES[0], gia_thue: 200000,
  ma_khu_vuc: 'KV01', quan_huyen: 'Hai Bà Trưng', imageUrl: '/images/pitch-5.svg' };
const render = (filters, total) => ejs.renderFile('views/pitch/list.ejs', {
  formatMoney, pitchTypeLabel, pitchTypes: PITCH_TYPES, pitches: total ? [pitch] : [],
  areas: [{ ...pitch, ten_khu_vuc: 'Bách Khoa' }],
  filters: { keyword: '', areaId: '', pitchType: '', sort: 'default', ...filters },
  pagination: { totalItems: total, page: 1, totalPages: Math.max(1, Math.ceil(total / 9)) },
});

test('one GET form resets the page and preserves literal filters in navigation', async () => {
  const keyword = 'Đỏ &  <x>_%';
  const html = await render({ keyword, areaId: 'KV01', pitchType: PITCH_TYPES[0], sort: 'price_desc' }, 10);
  for (const name of ['q', 'area', 'type', 'sort']) assert.equal(html.split('name="' + name + '"').length, 2);
  assert.doesNotMatch(html, /name="page"|<x>/);
  assert.match(html, /Bộ lọc \(2\)/);
  assert.match(html, /aria-current="page"/);
  const link = html.match(/href="([^"]+page=2)"/)[1];
  const params = new URL(link.replaceAll('&amp;', '&'), 'http://localhost').searchParams;
  assert.deepEqual(Object.fromEntries(params), { q: keyword, area: 'KV01', type: PITCH_TYPES[0], sort: 'price_desc', page: '2' });
});

test('single-page listing uses the shared card and limits reset and pagination to relevant states', async () => {
  const html = await render({}, 9);
  assert.match(html, /Sân Đỏ/);
  assert.match(html, /\/ca thường/);
  assert.doesNotMatch(html, /Xóa lọc|aria-current="page"/);
  const empty = await render({ keyword: 'xyz' }, 0);
  assert.match(empty, /Thử tên sân khác hoặc bỏ bớt bộ lọc\./);
  assert.match(empty, /Xem tất cả sân/);
  assert.doesNotMatch(empty, /<article|<nav/);
});

test('listing checks each upload without repeating the page or area queries', async t => {
  t.mock.method(repository, 'findDemoIdentities', async () => []);
  const rows = ['ok', 'missing'].map(name => ({ ...pitch, image_url: '/uploads/pitches/' + name }));
  const list = t.mock.method(repository, 'findPublicPitches', async () => ({ rows, total: 2 }));
  const areas = t.mock.method(repository, 'findAreas', async () => []);
  const result = await service.getPublicPitchList({}, path => path.endsWith('/ok'));
  assert.deepEqual(result.pitches.map(p => p.imageUrl), ['/uploads/pitches/ok', '/images/pitch-5.svg']);
  assert.equal(list.mock.callCount(), 1);
  assert.equal(areas.mock.callCount(), 1);
});

test('malformed area filters stay restrictive and safe for PostgreSQL text parameters', async t => {
  t.mock.method(repository, 'findAreas', async () => []);
  t.mock.method(repository, 'findDemoIdentities', async () => []);
  const list = t.mock.method(repository, 'findPublicPitches', async () => ({ rows: [], total: 0 }));
  const result = await service.getPublicPitchList({ area: 'KV01\0' });
  assert.equal(list.mock.calls[0].arguments[0].areaId, 'KV01\uFFFD');
  assert.equal(result.filters.areaId, 'KV01\uFFFD');
});

test('a bookmark past the final page reuses the count and fetches the final slice', async t => {
  const offsets = [];
  let counts = 0;
  t.mock.method(db, 'query', async (sql, params) => {
    if (sql.includes('AS total')) {
      counts++;
      return { rows: [{ total: 33 }] };
    }
    if (sql.includes('OFFSET')) offsets.push(params.at(-1));
    return { rows: [] };
  });
  const result = await service.getPublicPitchList({ page: '999', q: 'sân' });
  assert.equal(result.pagination.page, 4);
  assert.equal(offsets.at(-1), 27);
  assert.equal(counts, 1);
});
