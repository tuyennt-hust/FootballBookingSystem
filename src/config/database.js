const { Pool } = require('pg');
const config = require('./env');
const { logError } = require('../utils/logger');

const pool = new Pool({
  host: config.database.host,
  port: config.database.port,
  database: config.database.name,
  user: config.database.user,
  password: config.database.password,
  max: config.database.maxConnections,
  idleTimeoutMillis: config.database.idleTimeoutMillis,
  connectionTimeoutMillis: config.database.connectionTimeoutMillis,
});

// Dedicated pool for express-session store so auth transactions holding a client
// from `pool` (e.g. FOR SHARE OF tk during login) can never self-deadlock on saveSession().
const sessionPool = new Pool({
  host: config.database.host,
  port: config.database.port,
  database: config.database.name,
  user: config.database.user,
  password: config.database.password,
  max: Math.max(2, Math.min(5, config.database.maxConnections)),
  idleTimeoutMillis: config.database.idleTimeoutMillis,
  connectionTimeoutMillis: config.database.connectionTimeoutMillis,
});

pool.on('error', (error) => {
  logError('[DATABASE] Loi bat ngo trong PostgreSQL pool', error);
});

sessionPool.on('error', (error) => {
  logError('[DATABASE] Loi bat ngo trong PostgreSQL session pool', error);
});

async function query(text, params = []) {
  return pool.query(text, params);
}

// Own a top-level transaction. Work must use this client, never the pool.
async function withTransaction(work) {
  const client = await pool.connect();
  let committed = false;
  let discard = false;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    committed = true;
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      discard = true;
      logError('[DATABASE] Rollback failed, discarding client', rollbackError);
    }
    throw error;
  } finally {
    try {
      client.release(discard);
    } catch (releaseError) {
      if (committed) throw releaseError;
      logError('[DATABASE] Release failed after transaction error', releaseError);
    }
  }
}

async function healthCheck() {
  const result = await query('SELECT NOW() AS server_time');
  return result.rows[0];
}

async function testConnection() {
  const result = await pool.query(`
    SELECT
      current_database() AS database_name,
      current_user AS database_user,
      version() AS database_version,
      NOW() AS server_time
  `);

  return result.rows[0];
}

async function close() {
  await Promise.all([pool.end(), sessionPool.end()]);
}

module.exports = {
  pool,
  sessionPool,
  query,
  withTransaction,
  healthCheck,
  testConnection,
  close,
};
