// ============================================
// PHASE 3: MESSAGE QUEUE (RabbitMQ)
// ============================================
//
// 🎓 WHAT YOU'LL LEARN:
//    Decoupling the API from the database using a
//    message queue. The API is now FAST because it
//    only talks to Redis + RabbitMQ (both in-memory).
//    The slow DB write happens in a separate worker.
//
// 🔧 HOW IT WORKS:
//    API Flow:
//    1. DECR stock in Redis (atomic)
//    2. Publish order message to RabbitMQ
//    3. Return 202 Accepted immediately
//
//    Worker Flow (separate process):
//    1. Consume message from queue
//    2. Write to PostgreSQL
//    3. ACK the message
//
// 🍕 REAL-WORLD ANALOGY:
//    Like ordering at a restaurant:
//    - The waiter (API) takes your order quickly
//    - Puts the ticket on the kitchen rail (queue)
//    - The kitchen (worker) prepares it at its own pace
//    - You don't stand at the stove waiting
//
// ⚠️ TRADE-OFF:
//    The API now returns 202 (Accepted) not 200 (OK).
//    The order is confirmed but not yet processed.
//    The client needs to handle this async model
//    (poll for status, webhooks, etc.)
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

    // Step 1: Atomic stock check (same as Phase 2)
    const newStock = await redis.decr(`product:${config.productId}:stock`);

    if (newStock < 0) {
      await redis.incr(`product:${config.productId}:stock`);
      return res.status(400).json({
        success: false,
        message: 'Out of stock',
      });
    }

    // Step 2: Publish to queue instead of writing to DB
    // This is the key change from Phase 2.
    // The message goes to RabbitMQ (in-memory, sub-millisecond).
    // A separate worker will process it and write to DB.
    await queue.publish({
      productId: config.productId,
      userId,
      timestamp: Date.now(),
    });

    // Step 3: Return immediately with 202 Accepted
    // 202 means "I received your request and it will be processed"
    // (vs 200 which means "done right now")
    return res.status(202).json({
      success: true,
      message: 'Order accepted, processing...',
      remainingStock: newStock,
    });
  } catch (err) {
    console.error('[Phase3] Error:', err.message);
    return res.status(500).json({
      success: false,
      message: 'Internal error',
    });
  }
});

module.exports = router;
