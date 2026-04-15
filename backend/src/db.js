// ============================================
// PostgreSQL Connection
// ============================================
// We use a connection POOL, not a single connection.
// A pool maintains multiple connections and reuses them.
//
// Why? If 1000 requests hit at once, a single connection
// would queue them all. A pool of 20 can handle 20
// queries in parallel. But we cap it — opening 1000
// connections would crash Postgres.
// ============================================

const { Pool } = require('pg');
const config = require('./config');

const pool = new Pool({
  connectionString: config.db.connectionString,
  max: 20, // max connections in pool
});

pool.on('error', (err) => {
  console.error('[DB] Unexpected pool error:', err.message);
});

pool.on('connect', () => {
  console.log('[DB] New client connected to pool');
});

module.exports = {
  query: (text, params) => pool.query(text, params),
  pool,
};
