const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const config = require('../src/config/env');
const db = require('../src/config/database');
const { normalizeUsername, validateUsername, validatePassword, hashPassword } = require('../src/services/authService')._private;

async function initialize(client) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('football-fresh-init'))");
  const { rows: [target] } = await client.query(`
    SELECT current_schema() = 'public'
      AND NOT EXISTS (SELECT FROM pg_namespace WHERE nspname NOT IN ('public','information_schema')
                      AND nspname !~ '^pg_')
      AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace = 'public'::regnamespace)
      AND NOT EXISTS (SELECT FROM pg_proc WHERE pronamespace = 'public'::regnamespace)
      AND NOT EXISTS (SELECT FROM pg_type WHERE typnamespace = 'public'::regnamespace)
      AS empty`);
  if (!target.empty) throw new Error('NOT_EMPTY');

  for (const file of ['01_schema', '01_slots', '03_functions', '04_triggers', '05_views']) {
    await client.query(fs.readFileSync(path.join(__dirname, '../database', file + '.sql'), 'utf8'));
  }
}

async function readAccount(owner) {
  // Terminal input uses raw mode without an output stream or history. Pipes use the same line order.
  const input = readline.createInterface({ input: process.stdin, terminal: !!process.stdin.isTTY, historySize: 0 });
  const lines = input[Symbol.asyncIterator]();
  async function ask(label) {
    if (process.stdin.isTTY) process.stderr.write(label + ' (hidden)\n');
    const { value, done } = await lines.next();
    if (done || !value.trim()) throw new Error('INVALID_INPUT');
    return value;
  }
  try {
    const username = normalizeUsername(await ask('Username'));
    validateUsername(username);
    const name = owner ? (await ask('Owner display name')).trim() : null;
    if (name && name.length > 100) throw new Error('INVALID_INPUT');
    const password = await ask('Password (16+ characters, at most 72 UTF-8 bytes)');
    validatePassword(password);
    if (password.trim().length < 16 || password !== await ask('Confirm password')) {
      throw new Error('INVALID_INPUT');
    }
    return { username, owner, name, hash: await hashPassword(password) };
  } finally {
    input.close();
  }
}

async function insertAccount(client, { username, owner, name, hash }) {
  await client.query('LOCK TABLE tai_khoan IN SHARE ROW EXCLUSIVE MODE');
  const conflict = await client.query(`
    SELECT 1 FROM tai_khoan
    WHERE lower(ten_dang_nhap) = lower($1) OR ($2 AND vai_tro = 'Admin') LIMIT 1`,
    [username, !owner]);
  if (conflict.rowCount) throw new Error('CONFLICT');

  // Keep staff identifiers outside the KH / TK_KH customer sequence.
  const suffix = randomBytes(8).toString('hex');
  const id = 'TK_' + suffix;
  await client.query(`
    INSERT INTO tai_khoan (ma_tai_khoan, ten_dang_nhap, mat_khau, vai_tro)
    VALUES ($1, $2, $3, $4)`, [id, username, hash, owner ? 'Chu san' : 'Admin']);
  if (owner) {
    await client.query('INSERT INTO chu_san (ma_chu_san, ho_va_ten, ma_tai_khoan) VALUES ($1,$2,$3)',
      ['CS' + suffix, name, id]);
  }
}

async function provision() {
  const [mode, expected] = process.argv.slice(2);
  if (process.argv.length !== 4 || !['init', 'admin', 'owner'].includes(mode)
      || config.nodeEnv !== 'production' || expected !== config.database.name
      || ['postgres', 'template0', 'template1'].includes(expected)) {
    throw new Error('TARGET');
  }
  const account = mode === 'init' ? null : await readAccount(mode === 'owner');
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL search_path TO public');
    const { rows: [target] } = await client.query('SELECT current_database() AS db, current_user AS role');
    if (target.db !== expected || target.role !== config.database.user) throw new Error('TARGET');
    if (account) await insertAccount(client, account);
    else await initialize(client);
    await client.query('COMMIT');
    console.log('Provisioning completed.');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

provision().catch(error => {
  // Never forward SQL diagnostics, submitted fields or hashes to the console.
  const messages = {
    TARGET: 'Check production configuration and expected database name.',
    NOT_EMPTY: 'Refused: database is not empty. Review applicable migrations.',
    CONFLICT: 'Refused: username or initial administrator already exists.',
    INVALID_INPUT: 'Invalid or incomplete account input.',
  };
  const reason = ['INVALID_USERNAME', 'INVALID_PASSWORD'].includes(error.code) ? 'INVALID_INPUT' : error.message;
  console.error(messages[reason] || 'Provisioning failed. Check inputs, connectivity and database permissions.');
  process.exitCode = 1;
}).finally(() => db.close());
