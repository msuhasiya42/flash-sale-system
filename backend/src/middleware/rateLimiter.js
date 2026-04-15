// ============================================
// Rate Limiter Middleware
// ============================================
//
// 🎓 HOW IT WORKS:
//    Uses Redis INCR + EXPIRE to create a counter
//    per user that resets every second.
//
//    This is called a "Fixed Window" rate limiter.
//    It's not perfect (burst at window boundaries)
//    but it's simple and effective.
//
//    More advanced alternatives:
//    - Sliding Window: smooths out boundary bursts
//    - Token Bucket: allows controlled bursts
//    - Leaky Bucket: constant outflow rate
//
// ============================================

const redis = require('../redis');
const config = require('../config');

async function rateLimiter(req, res, next) {
  const userId = req.headers['x-user-id'] || req.ip;
  const key = `ratelimit:${userId}`;

  try {
    // INCR atomically increments (creates with value 1 if doesn't exist)
    const count = await redis.incr(key);

    // Set expiry only on the FIRST request (when count = 1)
    // This creates our 1-second window
    if (count === 1) {
      await redis.expire(key, config.rateLimit.windowSeconds);
    }

    // Check if over limit
    if (count > config.rateLimit.maxRequests) {
      return res.status(429).json({
        success: false,
        message: `Rate limit exceeded. Max ${config.rateLimit.maxRequests} requests per ${config.rateLimit.windowSeconds}s.`,
        retryAfterSeconds: config.rateLimit.windowSeconds,
      });
    }

    // Under limit — proceed
    next();
  } catch (err) {
    console.error('[RateLimiter] Redis error:', err.message);
    // If Redis is down, let the request through
    // (fail-open vs fail-closed — a design choice)
    next();
  }
}

module.exports = rateLimiter;
