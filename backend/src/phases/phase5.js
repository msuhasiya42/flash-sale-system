// ============================================
// PHASE 5: RATE LIMITING
// ============================================
//
// 🎓 WHAT YOU'LL LEARN:
//    Protecting your system from abusive users.
//    Even with Phases 1-4, a single bot can send
//    10,000 requests/second and hog all the stock.
//
// 🔧 HOW IT WORKS:
//    We use a Redis counter per user with a 1-second TTL.
//    Each request increments the counter. If it exceeds
//    the limit (5 req/sec), we reject with 429.
//
//    This is called a "Fixed Window" rate limiter.
//    It's simple and works well for our use case.
//
// ⚖️ PER-USER vs GLOBAL:
//    Global: "Only 100 total requests per second"
//      → One bot could consume all 100 slots
//    Per-User: "Each user gets 5 requests per second"
//      → Bot is limited, legitimate users unaffected
//
// 📖 REAL-WORLD:
//    Every major API (GitHub, Twitter, Stripe) uses
//    rate limiting. The 429 status code was created
//    specifically for this.
//
// ============================================

const express = require('express');
const router = express.Router();
const redis = require('../redis');
const queue = require('../queue');
const config = require('../config');
const rateLimiter = require('../middleware/rateLimiter');

// Apply rate limiter middleware before the buy handler
router.post('/buy', rateLimiter, async (req, res) => {
  try {
    const userId = req.headers['x-user-id'] || 'anonymous';
    const requestId = req.headers['x-request-id'];

    // Idempotency check (from Phase 4)
    if (!requestId) {
      return res.status(400).json({
        success: false,
        message: 'X-Request-Id header is required',
      });
    }

    const isNew = await redis.set(`request:${requestId}`, 'processing', 'EX', 3600, 'NX');
    if (!isNew) {
      return res.status(409).json({
        success: false,
        message: 'Duplicate request — already processed',
        requestId,
      });
    }

    // Atomic stock check (from Phase 2)
    const newStock = await redis.decr(`product:${config.productId}:stock`);
    if (newStock < 0) {
      await redis.incr(`product:${config.productId}:stock`);
      await redis.del(`request:${requestId}`);
      return res.status(400).json({
        success: false,
        message: 'Out of stock',
      });
    }

    // Queue publish (from Phase 3)
    await queue.publish({
      productId: config.productId,
      userId,
      requestId,
      timestamp: Date.now(),
    });

    await redis.set(`request:${requestId}`, 'completed', 'EX', 3600);

    return res.status(202).json({
      success: true,
      message: 'Order accepted, processing...',
      remainingStock: newStock,
      requestId,
    });
  } catch (err) {
    console.error('[Phase5] Error:', err.message);
    return res.status(500).json({
      success: false,
      message: 'Internal error',
    });
  }
});

module.exports = router;
