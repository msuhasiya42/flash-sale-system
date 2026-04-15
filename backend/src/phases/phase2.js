// ============================================
// PHASE 2: REDIS ATOMIC DECREMENT
// ============================================
//
// 🎓 WHAT YOU'LL LEARN:
//    Using Redis DECR to make the stock check atomic.
//    This completely eliminates the overselling bug.
//
// 🔧 HOW IT WORKS:
//    Redis is SINGLE-THREADED. When you call DECR,
//    it reads the value, decrements it, and returns
//    the new value — all as ONE operation that cannot
//    be interrupted.
//
//    If stock = 5 and 1000 requests call DECR:
//    - Request 1 gets 4
//    - Request 2 gets 3
//    - Request 3 gets 2
//    - Request 4 gets 1
//    - Request 5 gets 0
//    - Request 6 gets -1 → REJECTED
//    - Request 7 gets -2 → REJECTED
//    ...etc. Only 5 succeed. Exactly right.
//
// ⚠️ WHAT'S STILL BAD:
//    Every successful request still hits PostgreSQL
//    directly. Under extreme load, DB becomes the
//    bottleneck. Phase 3 fixes this.
//
// ============================================

const express = require('express');
const router = express.Router();
const db = require('../db');
const redis = require('../redis');
const config = require('../config');

router.post('/buy', async (req, res) => {
  try {
    // Step 1: Atomic decrement in Redis
    // This is the KEY fix. DECR is atomic — no race condition.
    const newStock = await redis.decr(`product:${config.productId}:stock`);

    // Step 2: Check if we oversold
    if (newStock < 0) {
      // We decremented past zero — undo it and reject.
      // INCR to restore the value we wrongly took.
      await redis.incr(`product:${config.productId}:stock`);
      return res.status(400).json({
        success: false,
        message: 'Out of stock',
      });
    }

    // Step 3: Stock reserved in Redis. Now write to DB.
    // ⚠️ This still hits DB directly — Phase 3 improves this.
    await db.query(
      'UPDATE products SET stock = stock - 1 WHERE id = $1',
      [config.productId]
    );

    await db.query(
      'INSERT INTO orders (product_id, user_id) VALUES ($1, $2)',
      [config.productId, req.headers['x-user-id'] || 'anonymous']
    );

    return res.status(200).json({
      success: true,
      message: 'Order placed!',
      remainingStock: newStock,
    });
  } catch (err) {
    console.error('[Phase2] Error:', err.message);

    // If DB write failed but Redis was decremented,
    // we should ideally roll back Redis. For learning
    // purposes we'll keep it simple here.
    return res.status(500).json({
      success: false,
      message: 'Internal error',
    });
  }
});

module.exports = router;
