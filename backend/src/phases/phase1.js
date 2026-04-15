// ============================================
// PHASE 1: NAIVE IMPLEMENTATION
// ============================================
//
// 🎓 WHAT YOU'LL LEARN:
//    This is how most beginners write a "buy" endpoint.
//    It looks correct but BREAKS under concurrent load.
//
// 🔍 THE BUG (Race Condition / TOCTOU):
//    1. Request A reads stock = 5
//    2. Request B reads stock = 5  (same value!)
//    3. Request A writes stock = 4, creates order
//    4. Request B writes stock = 4, creates order
//    → Two orders, but stock only decreased by 1
//
//    With 1000 concurrent users, you'll see stock go
//    NEGATIVE and far more than 100 orders created.
//
// 📖 REAL-WORLD IMPACT:
//    This exact bug has caused companies to sell more
//    inventory than they have, leading to cancelled
//    orders, angry customers, and financial losses.
//
// ============================================

const express = require('express');
const router = express.Router();
const db = require('../db');
const config = require('../config');

router.post('/buy', async (req, res) => {
  try {
    // Step 1: READ current stock from database
    // ⚠️ PROBLEM: Between this read and the update below,
    // hundreds of other requests can also read the same value.
    const result = await db.query(
      'SELECT stock FROM products WHERE id = $1',
      [config.productId]
    );

    const stock = result.rows[0].stock;

    // Step 2: CHECK if there's stock available
    if (stock <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Out of stock',
      });
    }

    // Step 3: DECREMENT stock using the STALE value we read
    // ⚠️ THIS IS THE BUG: We write back (stock - 1) using the
    // value we read earlier. If 50 requests all read stock=80,
    // they ALL write stock=79. That's 50 orders but stock only
    // dropped by 1. This is called a "lost update".
    //
    // Note: using "SET stock = stock - 1" would be atomic per-row,
    // but using the stale variable is the more common real-world
    // mistake — especially in ORMs where you modify a model
    // in memory and save it back.
    await db.query(
      'UPDATE products SET stock = $1 WHERE id = $2',
      [stock - 1, config.productId]
    );

    // Step 4: CREATE the order
    await db.query(
      'INSERT INTO orders (product_id, user_id) VALUES ($1, $2)',
      [config.productId, req.headers['x-user-id'] || 'anonymous']
    );

    return res.status(200).json({
      success: true,
      message: 'Order placed!',
      remainingStock: stock - 1, // ⚠️ This is also wrong — stale value
    });
  } catch (err) {
    console.error('[Phase1] Error:', err.message);
    return res.status(500).json({
      success: false,
      message: 'Internal error',
    });
  }
});

module.exports = router;
