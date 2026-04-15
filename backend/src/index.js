// ============================================
// Flash Sale System - API Server
// ============================================
// This is the entry point. It loads the right
// "buy" handler based on the PHASE env variable.
//
// PHASE=1 → Naive (broken under load)
// PHASE=2 → Redis atomic stock check
// PHASE=3 → Redis + RabbitMQ queue
// PHASE=4 → + Idempotency
// PHASE=5 → + Rate limiting
// PHASE=6 → + Waiting room
//
// Each phase BUILDS on the previous one.
// You can see exactly what changes by comparing
// the phase files side by side.
// ============================================

const express = require('express');
const config = require('./config');
const db = require('./db');
const redis = require('./redis');
const queue = require('./queue');

const app = express();
app.use(express.json());

// ---- Request Logging Middleware ----
// Logs every request with timing info.
// In production you'd use structured logging (winston, pino).
let requestCount = 0;
let successCount = 0;
let failCount = 0;

app.use((req, res, next) => {
  const start = Date.now();
  requestCount++;

  res.on('finish', () => {
    const duration = Date.now() - start;
    const status = res.statusCode;

    if (status >= 200 && status < 300) successCount++;
    else failCount++;

    // Only log non-health-check requests to keep logs clean
    if (req.path !== '/health') {
      console.log(`[${new Date().toISOString()}] ${req.method} ${req.path} → ${status} (${duration}ms)`);
    }
  });

  next();
});

// ---- Health Check ----
app.get('/health', (req, res) => {
  res.json({ status: 'ok', phase: config.phase });
});

// ---- Metrics Endpoint ----
// Simple counters. In production you'd use Prometheus.
app.get('/metrics', (req, res) => {
  res.json({
    phase: config.phase,
    requests: requestCount,
    success: successCount,
    failures: failCount,
  });
});

// ---- Stats Endpoint ----
// Check current DB state — useful after stress tests.
app.get('/stats', async (req, res) => {
  try {
    const stockResult = await db.query('SELECT stock FROM products WHERE id = $1', [config.productId]);
    const orderResult = await db.query('SELECT count(*) as count FROM orders');
    const redisStock = await redis.get(`product:${config.productId}:stock`);

    res.json({
      phase: config.phase,
      dbStock: stockResult.rows[0]?.stock,
      redisStock: redisStock ? parseInt(redisStock) : null,
      totalOrders: parseInt(orderResult.rows[0].count),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---- Reset Endpoint ----
// Resets stock and clears orders for re-testing.
app.post('/reset', async (req, res) => {
  try {
    await db.query('TRUNCATE orders RESTART IDENTITY');
    await db.query('UPDATE products SET stock = $1 WHERE id = $2', [config.initialStock, config.productId]);
    await redis.set(`product:${config.productId}:stock`, config.initialStock);
    await redis.del('waiting_room');

    // Reset counters
    requestCount = 0;
    successCount = 0;
    failCount = 0;

    res.json({ message: 'Reset complete', stock: config.initialStock });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---- Load Phase Handler ----
// This is the key: the PHASE env var picks which
// buy logic to use. Each phase file exports an
// Express router with POST /buy.
async function loadPhaseHandler() {
  const phase = config.phase;
  console.log(`\n${'='.repeat(50)}`);
  console.log(`  FLASH SALE SYSTEM — PHASE ${phase}`);
  console.log(`${'='.repeat(50)}\n`);

  const phaseDescriptions = {
    1: 'NAIVE — No protection. Will oversell under load.',
    2: 'REDIS DECR — Atomic stock check. No overselling.',
    3: 'QUEUE — Redis + RabbitMQ. DB protected from spikes.',
    4: 'IDEMPOTENT — Duplicate requests rejected.',
    5: 'RATE LIMITED — Per-user request throttling.',
    6: 'WAITING ROOM — Token-based entry queue.',
  };

  console.log(`  ${phaseDescriptions[phase] || 'Unknown phase'}\n`);

  // Phases 3+ need RabbitMQ connection
  if (phase >= 3) {
    await queue.connect();
  }

  // Phases 2+ need Redis stock initialization
  if (phase >= 2) {
    const result = await db.query('SELECT stock FROM products WHERE id = $1', [config.productId]);
    const currentStock = result.rows[0].stock;
    await redis.set(`product:${config.productId}:stock`, currentStock);
    console.log(`[Init] Redis stock set to ${currentStock}`);
  }

  // Load the phase handler
  const handler = require(`./phases/phase${phase}`);
  app.use('/', handler);

  console.log(`\n  Server ready on port ${config.port}`);
  console.log(`  Try: POST http://localhost:${config.port}/buy`);
  console.log(`  Stats: GET http://localhost:${config.port}/stats\n`);
}

// ---- Start Server ----
async function start() {
  try {
    // Verify DB connection
    await db.query('SELECT 1');
    console.log('[Init] Database connected');

    await loadPhaseHandler();

    app.listen(config.port, () => {
      console.log(`[Init] Listening on port ${config.port}`);
    });
  } catch (err) {
    console.error('[Init] Failed to start:', err.message);
    process.exit(1);
  }
}

start();
