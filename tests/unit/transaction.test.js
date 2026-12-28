const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../../src/config/database');
const auth = require('../../src/repositories/authRepository');
const owner = require('../../src/repositories/ownerRepository');
const { getHealth } = require('../../src/controllers/healthController');

test('account share lock covers the awaited callback even for a missing account', async t => {
  const client = fakeClient();
  t.mock.method(db.pool, 'connect', async () => client);
  const query = client.query.bind(client);
  client.query = async (sql, params) => {
    if (!sql.includes('FOR SHARE OF tk')) return query(sql);
    assert.deepEqual(params, ['TK1']);
    client.calls.push('lock');
    return { rows: [] };
  };
  const result = await auth.withActiveAccountLock('TK1', async account => {
    assert.equal(account, null);
    await new Promise(resolve => setImmediate(resolve));
    client.calls.push('callback');
    return 42;
  });
  assert.equal(result, 42);
  assert.deepEqual(client.calls, ['BEGIN', 'lock', 'callback', 'COMMIT', 'release']);
});

const pitch = { pitchId: 'S01', ownerId: 'CS01', status: 'Hoat dong' };
for (const unchanged of [true, false]) {
  test('pitch status reloads before commit, unchanged=' + unchanged, async t => {
    const client = fakeClient();
    t.mock.method(db.pool, 'connect', async () => client);
    const query = client.query.bind(client);
    client.query = async (sql, params) => {
      if (!params) return query(sql);
      if (sql.includes('UPDATE san_bong')) {
        assert.deepEqual(params, [pitch.status, pitch.pitchId, pitch.ownerId]);
        return client.calls.push('update');
      }
      assert.deepEqual(params, [pitch.pitchId, pitch.ownerId]);
      if (sql.includes('FOR UPDATE')) {
        client.calls.push('lock');
        return { rowCount: 1, rows: [{ trang_thai: unchanged ? pitch.status : 'Bao tri' }] };
      }
      client.calls.push('reload');
      return { rows: [pitch] };
    };
    assert.equal(await owner.updatePitchStatus(pitch), pitch);
    assert.deepEqual(client.calls, ['BEGIN', 'lock', ...(unchanged ? [] : ['update']), 'reload', 'COMMIT', 'release']);
  });
}

for (const account of [true, false]) {
  test('failed rollback discards client and preserves ' + (account ? 'callback error' : 'ownership error'), async t => {
    const client = fakeClient({ ROLLBACK: new Error('rollback'), release: new Error('release') });
    t.mock.method(console, 'error', () => {});
    t.mock.method(db.pool, 'connect', async () => client);
    const query = client.query.bind(client);
    client.query = async sql => sql.includes('FOR ') ? { rows: [], rowCount: 0 } : query(sql);
    const failure = new Error('callback');
    if (account) {
      await assert.rejects(auth.withActiveAccountLock('TK1', async () => { throw failure; }), e => e === failure);
    } else {
      await assert.rejects(owner.updatePitchStatus(pitch), { code: 'OWNER_PITCH_NOT_FOUND' });
    }
    assert.deepEqual(client.calls, ['BEGIN', 'ROLLBACK', 'discard']);
  });
}

function fakeClient(failures = {}) {
  const calls = [];
  return {
    calls,
    async query(sql) {
      calls.push(sql);
      if (failures[sql]) throw failures[sql];
    },
    release(discard) {
      calls.push(discard ? 'discard' : 'release');
      if (failures.release) throw failures.release;
    },
  };
}

test('transaction awaits work on its own client, commits and releases before returning', async t => {
  const client = fakeClient();
  const connect = t.mock.method(db.pool, 'connect', async () => client);
  t.mock.method(db.pool, 'query', () => assert.fail('unexpected pool query'));
  const result = { id: 42 };
  const actual = await db.withTransaction(async tx => {
    assert.equal(tx, client);
    await tx.query('first');
    await new Promise(resolve => setImmediate(resolve));
    await tx.query('last');
    return result;
  });
  assert.equal(actual, result);
  assert.equal(connect.mock.callCount(), 1);
  assert.deepEqual(client.calls, ['BEGIN', 'first', 'last', 'COMMIT', 'release']);
});

test('acquisition failure has no callback or cleanup on an unowned client', async t => {
  const error = new Error('connect');
  const connect = t.mock.method(db.pool, 'connect', async () => { throw error; });
  await assert.rejects(db.withTransaction(() => assert.fail()), e => e === error);
  assert.equal(connect.mock.callCount(), 1);
});

for (const stage of ['BEGIN', 'sync', 'work', 'COMMIT', 'ROLLBACK', 'release']) {
  test(`transaction preserves primary error and releases once on ${stage} failure`, async t => {
    const primary = new Error('primary');
    const cleanup = stage === 'ROLLBACK' || stage === 'release';
    const client = fakeClient(cleanup
      ? { work: primary, [stage]: new Error('cleanup') }
      : { [stage]: primary });
    t.mock.method(db.pool, 'connect', async () => client);
    const diagnostics = t.mock.method(console, 'error', () => {});
    await assert.rejects(db.withTransaction(tx => {
      if (stage === 'sync') throw primary;
      return tx.query('work');
    }), e => e === primary);
    const expected = ['BEGIN'];
    if (!['BEGIN', 'sync'].includes(stage)) expected.push('work');
    if (stage === 'COMMIT') expected.push('COMMIT');
    expected.push('ROLLBACK', stage === 'ROLLBACK' ? 'discard' : 'release');
    assert.deepEqual(client.calls, expected);
    assert.equal(diagnostics.mock.callCount(), cleanup ? 1 : 0);
  });
}

test('release failure after commit never retries or rolls back committed work', async t => {
  const error = new Error('release');
  const client = fakeClient({ release: error });
  t.mock.method(db.pool, 'connect', async () => client);
  await assert.rejects(db.withTransaction(() => 1), e => e === error);
  assert.deepEqual(client.calls, ['BEGIN', 'COMMIT', 'release']);
});

test('overlapping transactions retain independent clients and outcomes', async t => {
  const clients = [fakeClient(), fakeClient()];
  let index = 0;
  t.mock.method(db.pool, 'connect', async () => clients[index++]);
  const ready = Promise.withResolvers();
  const first = db.withTransaction(async tx => {
    await ready.promise;
    await tx.query('first');
    return 42;
  });
  const second = db.withTransaction(async tx => {
    await tx.query('second');
    throw new Error('abort');
  });
  await assert.rejects(second, /abort/);
  ready.resolve();
  assert.equal(await first, 42);
  assert.deepEqual(clients[0].calls, ['BEGIN', 'first', 'COMMIT', 'release']);
  assert.deepEqual(clients[1].calls, ['BEGIN', 'second', 'ROLLBACK', 'release']);
});

test('seven status consumers share the application pool query and propagate failures', async t => {
  const row = { server_time: new Date() };
  const failure = new Error('unavailable');
  let offline = false;
  const query = t.mock.method(db.pool, 'query', async (sql, params) => {
    assert.equal(sql, 'SELECT NOW() AS server_time');
    assert.deepEqual(params, []);
    if (offline) throw failure;
    return { rows: [row] };
  });
  t.mock.method(db.sessionPool, 'query', () => assert.fail('unexpected session query'));
  for (const name of ['admin', 'auth', 'booking', 'customer', 'owner', 'payment', 'pitch']) {
    const repo = require(`../../src/repositories/${name}Repository`);
    const service = require(`../../src/services/${name}Service`);
    assert.equal(repo.healthCheck, db.healthCheck);
    offline = false;
    assert.equal(await service.getStatus(), row);
    offline = true;
    await assert.rejects(service.getStatus(), e => e === failure);
  }
  assert.equal(query.mock.callCount(), 14);
});

test('application health translates connectivity failure to a safe 503', async t => {
  const failure = new Error('private diagnostic');
  t.mock.method(db.pool, 'query', async () => { throw failure; });
  const error = await getHealth({}, {}, e => e);
  assert.equal(error.status, 503);
  assert.equal(error.code, 'DATABASE_UNAVAILABLE');
  assert.equal(error.cause, failure);
  assert.doesNotMatch(error.message, /private diagnostic/);
});
