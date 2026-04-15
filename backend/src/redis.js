// ============================================
// Redis Connection
// ============================================
// Redis is SINGLE-THREADED. Every command runs
// one at a time, in order. This is what makes
// DECR atomic — no two commands can interleave.
//
// That's the key insight for Phase 2: we move
// the stock check from Postgres (which CAN have
// concurrent reads) to Redis (which CANNOT).
// ============================================

const Redis = require('ioredis');
const config = require('./config');

const redis = new Redis(config.redis.url, {
  retryStrategy(times) {
    // Exponential backoff: wait longer each retry
    const delay = Math.min(times * 200, 5000);
    console.log(`[Redis] Reconnecting in ${delay}ms (attempt ${times})`);
    return delay;
  },
  maxRetriesPerRequest: 3,
});

redis.on('connect', () => console.log('[Redis] Connected'));
redis.on('error', (err) => console.error('[Redis] Error:', err.message));

module.exports = redis;
