// ============================================
// PHASE 4: IDEMPOTENCY
// ============================================
//
// 🎓 WHAT YOU'LL LEARN:
//    Handling duplicate requests safely. Users
//    double-click, networks retry, load balancers
//    resend — you MUST handle this.
//
// 🔧 HOW IT WORKS:
//    The CLIENT sends a unique X-Request-Id header.
//    Before processing, we check if we've already
//    seen this ID. If yes → reject as duplicate.
//
//    The key insight: the CLIENT generates the ID.
//    If they retry, they send the SAME ID. That's
//    how we know it's a duplicate.
//
// 📖 REAL-WORLD EXAMPLES:
//    - Stripe: every API call takes an Idempotency-Key
//    - PayPal: uses X-PayPal-Request-Id
//    - AWS: many APIs have ClientToken parameter
//
//    Without this, a network glitch that causes a
//    retry could charge a customer twice.
//
// ============================================

const express = require('express');
const router = express.Router();
const redis = require('../redis');
const queue = require('../queue');
const config = require('../config');

router.post('/buy', async (req, res) => {
  try {
    const userId = req.headers['x-user-id'] || 'anonymous';
    const requestId = req.headers['x-request-id'];

    // Step 1: Require a request ID
    if (!requestId) {
      return res.status(400).json({
        success: false,
        message: 'X-Request-Id header is required',
      });
    }

    // Step 2: Check if we've already processed this request
    // SETNX = "SET if Not eXists"
    // - If the key doesn't exist → sets it and returns "OK"
    // - If the key exists → returns null (duplicate!)
    // EX 3600 = expires in 1 hour (cleanup)
    // NX = "only set if key does NOT exist"
    // Returns "OK" if set, null if key already existed
    const isNew = await redis.set(`request:${requestId}`, 'processing', 'EX', 3600, 'NX');

    if (!isNew) {
      // We've seen this request ID before
      return res.status(409).json({
        success: false,
        message: 'Duplicate request — already processed',
        requestId,
      });
    }

    // Step 3: Atomic stock check (same as Phase 2/3)
    const newStock = await redis.decr(`product:${config.productId}:stock`);

    if (newStock < 0) {
      await redis.incr(`product:${config.productId}:stock`);
      // Clean up the idempotency key since we didn't process
      await redis.del(`request:${requestId}`);
      return res.status(400).json({
        success: false,
        message: 'Out of stock',
      });
    }

    // Step 4: Publish to queue with requestId for worker dedup
    await queue.publish({
      productId: config.productId,
      userId,
      requestId,
      timestamp: Date.now(),
    });

    // Mark as completed
    await redis.set(`request:${requestId}`, 'completed', 'EX', 3600);

    return res.status(202).json({
      success: true,
      message: 'Order accepted, processing...',
      remainingStock: newStock,
      requestId,
    });
  } catch (err) {
    console.error('[Phase4] Error:', err.message);
    return res.status(500).json({
      success: false,
      message: 'Internal error',
    });
  }
});

module.exports = router;
