const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('../../src/services/ownerService');
const repository = require('../../src/repositories/ownerRepository');
const owner = { role: 'Chu san', ownerId: 'CS01' };

test('owner pitch page scopes filters to the session, bounds deep pages and resolves missing images', async t => {
  t.mock.method(repository, 'findPitchPage', async ({ ownerId, q, type, status, sort, limit, offset }) => {
    assert.equal(ownerId, 'CS01');
    assert.equal(q, 'Sân một');
    assert.equal(type, 'San 5 nguoi');
    assert.equal(status, 'Bao tri');
    assert.equal(sort, '');
    assert.equal(limit, 10);
    return { total: 1, rows: offset ? [] : [{
      ma_san: 'SX', loai_san: type, trang_thai: status, gia_thue: '10000000',
      image_url: '/uploads/pitches/missing.png',
    }] };
  });
  const query = { ownerId: 'CS02', q: '  Sân   một ', type: 'San 5 nguoi', status: 'Bao tri', sort: 'unknown', page: 999 };
  const result = await service.getPitchPage(query, owner, () => false);
  assert.equal(result.pagination.page, 1);
  assert.equal(result.pitches[0].imageUrl, '/images/pitch-5.svg');
  assert.equal(result.pitches[0].statusMeta.label, 'Bảo trì');
  await assert.rejects(service.getPitchPage(query, { role: 'Admin' }), { status: 403 });
});

test('status changes require consent on the web form and reject an outdated pitch under lock', async t => {
  const db = require('../../src/config/database');
  const input = { status: 'Bao tri', previous: 'Hoat dong' };
  await assert.rejects(service.changePitchStatus('S01', input, owner), { status: 422 });
  const calls = [];
  t.mock.method(db.pool, 'connect', async () => ({
    async query(sql) {
      if (!sql.includes('FOR UPDATE')) {
        calls.push(sql);
        return {};
      }
      calls.push('lock');
      return { rowCount: 1, rows: [{ trang_thai: 'Ngung hoat dong' }] };
    },
    release() {},
  }));
  await assert.rejects(service.changePitchStatus('S01', { ...input, confirm: 'yes' }, owner),
    { status: 409, code: 'PITCH_STATUS_CHANGED' });
  assert.deepEqual(calls, ['BEGIN', 'lock', 'ROLLBACK']);
});

test('an outdated edit cannot replace newer pitch details or an uploaded image', async t => {
  const db = require('../../src/config/database');
  const calls = [];
  t.mock.method(db.pool, 'connect', async () => ({
    async query(sql) {
      calls.push(sql.includes('FOR UPDATE') ? 'lock' : sql);
      return { rowCount: 1, rows: [{ revision: '95' }] };
    },
    release() {},
  }));
  await assert.rejects(service.updatePitch('S01', {
    name: 'Sân 1', address: 'Hà Nội', pitchType: 'San 7 nguoi', price: '500000', areaId: 'KV01', revision: '94',
  }, owner), { status: 409, code: 'PITCH_EDIT_CHANGED' });
  assert.deepEqual(calls, ['BEGIN', 'lock', 'ROLLBACK']);
});
