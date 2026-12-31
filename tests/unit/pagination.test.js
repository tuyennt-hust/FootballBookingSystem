const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../../src/config/database');
const { bind, pageRows } = require('../../src/repositories/pagination');
const admin = require('../../src/repositories/adminRepository');
const booking = require('../../src/repositories/bookingRepository');
const owner = require('../../src/repositories/ownerRepository');
const pitchService = require('../../src/services/pitchService');

function recordQueries(t) {
  const calls = [];
  t.mock.method(db, 'query', async (sql, params) => {
    calls.push({ sql, params });
    return { rows: sql.includes('AS total') ? [{ total: '35' }] : [] };
  });
  return calls;
}

test('binding preserves zero, false and null without mutating filters during paging', async t => {
  const calls = recordQueries(t);
  const params = [];
  assert.equal(bind(params, 0), '$1');
  assert.equal(bind(params, false), '$2');
  assert.equal(bind(params, null), '$3');
  await pageRows('SELECT $1, $2, $3', Object.freeze(params), 0, 0);
  assert.deepEqual(calls[0], { sql: 'SELECT $1, $2, $3 LIMIT $4 OFFSET $5', params: [0, false, null, 0, 0] });
});

test('admin search binds one pattern for the whole OR group before exact filters', async t => {
  const calls = recordQueries(t);
  const q = "Sân O'Brien_%";
  const result = await admin.findBookings({
    q, bookingStatus: 'Da xac nhan', paymentStatus: 'Chua thanh toan', limit: 12, offset: 48,
  });
  assert.deepEqual(result, { rows: [], total: 35 });
  const [count, list] = calls;
  for (const { sql } of calls) {
    assert(!sql.includes(q));
    assert.equal(sql.match(/ILIKE \$1/g).length, 3);
    assert.match(sql, /LEFT JOIN thanh_toan tt ON tt\.ma_dat_san = ds\.ma_dat_san/);
    assert.match(sql, /\) AND ds\.trang_thai_dat = \$2 AND tt\.trang_thai_thanh_toan = \$3/);
  }
  assert.deepEqual(count.params, [`%${q}%`, 'Da xac nhan', 'Chua thanh toan']);
  assert.deepEqual(list.params, [...count.params, 12, 48]);
  assert.match(list.sql, /LIMIT \$4 OFFSET \$5$/);
});

test('concurrent scopes retain independent count and list parameters', async t => {
  const calls = recordQueries(t);
  await Promise.all([
    booking.findCustomerBookings({ customerId: 'KH01', status: '', limit: 8, offset: 0 }),
    owner.findOwnerBookings({ ownerId: 'CS01', status: null, pitchId: 'S01', limit: 10, offset: 20 }),
  ]);
  assert.equal(new Set(calls.map(c => c.params)).size, 4);
  for (const { sql, params } of calls) {
    const isOwner = params[0] === 'CS01';
    assert.match(sql, isOwner ? /sb.ma_chu_san = \$1 AND ds.ma_san = \$2/ : /ds.ma_khach_hang = \$1/);
    const expected = isOwner ? ['CS01', 'S01'] : ['KH01'];
    if (sql.includes('OFFSET')) expected.push(...(isOwner ? [10, 20] : [8, 0]));
    assert.deepEqual(params, expected);
  }
});

test('public sorting uses trusted service choices and normalizes page and search input', async t => {
  const calls = recordQueries(t);
  for (const [sort, order] of [
    ['price_asc', 'sb.gia_thue ASC, sb.ten_san ASC, sb.ma_san ASC'],
    ['price_desc', 'sb.gia_thue DESC, sb.ten_san ASC, sb.ma_san ASC'],
    ['name_asc', 'sb.ten_san ASC, sb.ma_san ASC'],
    ['constructor', 'sb.ma_san ASC'],
    ['unknown', 'sb.ma_san ASC'],
  ]) {
    calls.length = 0;
    const result = await pitchService.getPublicPitchList({ sort, q: '   ', page: '-1' });
    const data = calls.find(c => c.sql.includes('OFFSET'));
    assert(data.sql.includes('ORDER BY ' + order + ' LIMIT $1 OFFSET $2'));
    assert.deepEqual(data.params, [9, 0]);
    assert.equal(result.pagination.page, 1);
  }
});

test('public pitch search binds literal text once and shares the complete predicate across pages and counts', async t => {
  const calls = recordQueries(t);
  const keyword = "Đình  O'Brien-10.5%_\\";
  const result = await pitchService.getPublicPitchList({
    q: ' ' + keyword + ' ', area: 'KV01', type: 'San 5 nguoi', page: '2',
  });
  const list = calls.find(c => c.sql.includes('OFFSET'));
  const count = calls.find(c => c.sql.includes('AS total'));
  assert.equal(result.filters.keyword, keyword);
  assert.deepEqual(count.params, [keyword, 'KV01', 'San 5 nguoi']);
  assert.deepEqual(list.params, [...count.params, 9, 9]);
  assert.equal(list.sql.split('WHERE ')[1].split('ORDER BY')[0].trim(), count.sql.split('WHERE ')[1].trim());
  assert(!list.sql.includes(keyword));
});

test('search reads stored fields and folds only the bound keyword in both queries', async t => {
  const calls = recordQueries(t);
  await pitchService.getPublicPitchList({ q: 'Đống  Đa' });
  const searches = calls.filter(c => c.sql.includes('FROM san_bong sb'));
  assert.equal(searches.length, 2);
  for (const { sql, params } of searches) {
    assert.equal(params[0], 'Đống  Đa');
    for (const field of ['sb.ten_san', 'sb.dia_chi', 'kv.ten_khu_vuc', 'kv.quan_huyen']) {
      assert.ok(sql.includes(field + '_search'));
    }
    assert.match(sql, /fn_pitch_search\(\$1\)/);
    assert.doesNotMatch(sql, /normalize\(|translate\(|regexp_replace\(/i);
  }
});

test('public pitch keywords retain readable accents, bound length and ignore non-string values', async t => {
  const calls = recordQueries(t);
  for (const [q, expected] of [
    [undefined, ''], [[], ''], [' \t ', ''], ['  BÁCH   Khoa ', 'BÁCH   Khoa'],
    ['ế'.repeat(101).normalize('NFD'), 'ế'.repeat(100)],
    ['a'.repeat(99) + '⚽', 'a'.repeat(99) + '⚽'],
    ['a'.repeat(99) + '😀', 'a'.repeat(99)],
  ]) {
    calls.length = 0;
    const { filters } = await pitchService.getPublicPitchList({ q });
    assert.equal(filters.keyword, expected);
    if (!expected) assert.deepEqual(calls.find(c => c.sql.includes('OFFSET')).params, [9, 0]);
  }
});
