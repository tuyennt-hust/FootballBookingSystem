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
    assert.match(sql, /\) AND v.trang_thai_dat = \$2 AND v.trang_thai_thanh_toan = \$3/);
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
