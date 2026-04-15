// ============================================
// Waiting Room Middleware
// ============================================
//
// 🎓 HOW IT WORKS:
//    Validates the X-Room-Token header before
//    allowing access to the buy endpoint.
//
//    The token must:
//    1. Exist in Redis
//    2. Have status "active" (not "waiting")
//
//    This is checked as middleware so the buy
//    handler doesn't need to know about it.
//
// ============================================

const redis = require('../redis');

async function waitingRoom(req, res, next) {
  const token = req.headers['x-room-token'];

  if (!token) {
    return res.status(403).json({
      success: false,
      message: 'X-Room-Token header required. Join the waiting room first: POST /waiting-room/join',
    });
  }

  try {
    const data = await redis.get(`token:${token}`);

    if (!data) {
      return res.status(403).json({
        success: false,
        message: 'Token expired or invalid. Please rejoin the waiting room.',
      });
    }

    const parsed = JSON.parse(data);

    if (parsed.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Not your turn yet. Please wait for your token to become active.',
        status: parsed.status,
      });
    }

    // Token is valid and active — proceed
    next();
  } catch (err) {
    console.error('[WaitingRoom] Error:', err.message);
    next(); // Fail-open
  }
}

module.exports = waitingRoom;
