// ============================================
// PHASE 6: WAITING ROOM
// ============================================
//
// 🎓 WHAT YOU'LL LEARN:
//    Controlling HOW MANY users can even attempt to
//    buy at the same time. This is the front door.
//
// 🔧 HOW IT WORKS:
//    1. User hits POST /waiting-room/join → gets a token
//    2. System tracks how many active buyers exist
//    3. If under limit (e.g., 50) → token is "active"
//    4. If over limit → token is "waiting" with position
//    5. POST /buy requires an active token
//
// 🍕 REAL-WORLD ANALOGY:
//    Like a nightclub bouncer:
//    - Only 50 people inside at a time
//    - Everyone else waits in line
//    - When someone leaves, next person enters
//    - No one storms the door
//
// 📖 REAL-WORLD EXAMPLES:
//    - Ticketmaster: "You are #4,521 in the queue"
//    - Nike SNKRS: Random draw before purchase
//    - AWS Console: Throttles during outages
//    - Gov't websites: Virtual queues during tax season
//
// ============================================

const express = require('express');
const router = express.Router();
const redis = require('../redis');
const queue = require('../queue');
const config = require('../config');
const rateLimiter = require('../middleware/rateLimiter');
const waitingRoom = require('../middleware/waitingRoom');

// ---- Join the waiting room ----
router.post('/waiting-room/join', async (req, res) => {
  try {
    const userId = req.headers['x-user-id'] || `user-${Date.now()}`;
    const { v4: uuidv4 } = require('uuid');
    const token = uuidv4();

    // Add to waiting room sorted set (score = timestamp for FIFO ordering)
    await redis.zadd('waiting_room', Date.now(), token);

    // Check position in queue
    const position = await redis.zrank('waiting_room', token);

    // If within active limit, activate the token
    if (position < config.waitingRoom.maxActive) {
      await redis.set(
        `token:${token}`,
        JSON.stringify({ userId, status: 'active' }),
        'EX',
        config.waitingRoom.tokenTtlSeconds
      );

      return res.status(200).json({
        success: true,
        token,
        status: 'active',
        message: 'You can buy now! Use this token in the X-Room-Token header.',
        position: position + 1,
        expiresInSeconds: config.waitingRoom.tokenTtlSeconds,
      });
    }

    // Over the limit — user must wait
    await redis.set(
      `token:${token}`,
      JSON.stringify({ userId, status: 'waiting' }),
      'EX',
      config.waitingRoom.tokenTtlSeconds
    );

    return res.status(200).json({
      success: true,
      token,
      status: 'waiting',
      message: 'You are in the queue. Please wait for your turn.',
      position: position + 1,
      estimatedWaitSeconds: (position - config.waitingRoom.maxActive) * 2,
    });
  } catch (err) {
    console.error('[Phase6] Waiting room error:', err.message);
    return res.status(500).json({ success: false, message: 'Internal error' });
  }
});

// ---- Check waiting room status ----
router.get('/waiting-room/status', async (req, res) => {
  try {
    const token = req.headers['x-room-token'];
    if (!token) {
      return res.status(400).json({ success: false, message: 'X-Room-Token header required' });
    }

    const data = await redis.get(`token:${token}`);
    if (!data) {
      return res.status(404).json({ success: false, message: 'Token expired or invalid' });
    }

    const position = await redis.zrank('waiting_room', token);
    const parsed = JSON.parse(data);

    // Check if they've moved into active range
    if (parsed.status === 'waiting' && position !== null && position < config.waitingRoom.maxActive) {
      parsed.status = 'active';
      await redis.set(
        `token:${token}`,
        JSON.stringify(parsed),
        'EX',
        config.waitingRoom.tokenTtlSeconds
      );
    }

    return res.json({
      success: true,
      status: parsed.status,
      position: position !== null ? position + 1 : null,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Internal error' });
  }
});

// ---- Buy endpoint (requires active token) ----
router.post('/buy', rateLimiter, waitingRoom, async (req, res) => {
  try {
    const userId = req.headers['x-user-id'] || 'anonymous';
    const requestId = req.headers['x-request-id'];
    const roomToken = req.headers['x-room-token'];

    // Idempotency check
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

    // Atomic stock check
    const newStock = await redis.decr(`product:${config.productId}:stock`);
    if (newStock < 0) {
      await redis.incr(`product:${config.productId}:stock`);
      await redis.del(`request:${requestId}`);
      return res.status(400).json({
        success: false,
        message: 'Out of stock',
      });
    }

    // Queue publish
    await queue.publish({
      productId: config.productId,
      userId,
      requestId,
      timestamp: Date.now(),
    });

    await redis.set(`request:${requestId}`, 'completed', 'EX', 3600);

    // Remove from waiting room (free up slot for next person)
    if (roomToken) {
      await redis.zrem('waiting_room', roomToken);
      await redis.del(`token:${roomToken}`);
    }

    return res.status(202).json({
      success: true,
      message: 'Order accepted, processing...',
      remainingStock: newStock,
      requestId,
    });
  } catch (err) {
    console.error('[Phase6] Error:', err.message);
    return res.status(500).json({
      success: false,
      message: 'Internal error',
    });
  }
});

module.exports = router;
