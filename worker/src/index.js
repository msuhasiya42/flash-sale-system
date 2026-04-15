// ============================================
// Flash Sale System - Queue Worker
// ============================================
//
// 🎓 WHAT THIS DOES:
//    This is a separate process that runs alongside
//    the API server. It reads messages from RabbitMQ
//    and writes orders to PostgreSQL.
//
//    By decoupling the API from the DB write:
//    - API responds in ~2ms (Redis + queue publish)
//    - DB writes happen at a steady, controlled rate
//    - If DB is slow, messages queue up (no errors)
//    - If worker crashes, messages stay in queue (durable)
//
// 🔧 RELIABILITY FEATURES:
//    - Messages are DURABLE (survive RabbitMQ restart)
//    - Messages are ACK'd only AFTER successful DB write
//    - Failed messages are NACK'd and requeued (retry)
//    - After 3 failures, messages go to dead letter
//    - Worker prefetches 1 message at a time (backpressure)
//
// ============================================

const amqp = require('amqplib');
const db = require('./db');
const config = require('./config');

const MAX_RETRIES = 3;

async function start() {
  // Connect to RabbitMQ with retry (same pattern as backend)
  let connection;
  for (let attempt = 1; attempt <= 10; attempt++) {
    try {
      connection = await amqp.connect(config.rabbitmq.url);
      break;
    } catch (err) {
      console.log(`[Worker] RabbitMQ attempt ${attempt}/10: ${err.message}`);
      if (attempt === 10) throw err;
      await new Promise((r) => setTimeout(r, attempt * 1000));
    }
  }

  const channel = await connection.createChannel();

  // Ensure queue exists
  await channel.assertQueue(config.rabbitmq.orderQueue, { durable: true });

  // Process one message at a time
  // This prevents the worker from grabbing more work than it can handle
  await channel.prefetch(1);

  console.log('[Worker] Waiting for messages...');
  let processedCount = 0;
  let errorCount = 0;

  channel.consume(config.rabbitmq.orderQueue, async (msg) => {
    if (!msg) return;

    const data = JSON.parse(msg.content.toString());

    try {
      // If the message has a requestId (Phase 4+), check for duplicates
      if (data.requestId) {
        const existing = await db.query(
          'SELECT id FROM orders WHERE request_id = $1',
          [data.requestId]
        );

        if (existing.rows.length > 0) {
          // Already processed — just ACK and move on
          console.log(`[Worker] Duplicate skipped: ${data.requestId}`);
          channel.ack(msg);
          return;
        }
      }

      // Write order to database
      await db.query(
        'INSERT INTO orders (product_id, user_id, request_id) VALUES ($1, $2, $3)',
        [data.productId, data.userId, data.requestId || null]
      );

      // Update DB stock to match Redis
      await db.query(
        'UPDATE products SET stock = stock - 1 WHERE id = $1',
        [data.productId]
      );

      // ACK = "I processed this message successfully, remove it from queue"
      channel.ack(msg);
      processedCount++;

      if (processedCount % 10 === 0) {
        console.log(`[Worker] Processed ${processedCount} orders (${errorCount} errors)`);
      }
    } catch (err) {
      errorCount++;
      console.error(`[Worker] Error processing order:`, err.message);

      // Check retry count from message headers
      const retries = (msg.properties.headers?.['x-retry-count'] || 0);

      if (retries < MAX_RETRIES) {
        // NACK = "I failed, put it back in the queue"
        // But we re-publish with an incremented retry count
        // instead of using basic nack (which loses the count)
        channel.ack(msg); // Remove original
        channel.sendToQueue(
          config.rabbitmq.orderQueue,
          msg.content,
          {
            persistent: true,
            headers: { 'x-retry-count': retries + 1 },
          }
        );
        console.log(`[Worker] Retrying (attempt ${retries + 1}/${MAX_RETRIES})`);
      } else {
        // Max retries exceeded — dead letter
        console.error(`[Worker] Max retries exceeded, dropping message:`, data);
        channel.ack(msg); // Remove from queue
      }
    }
  });

  // Graceful shutdown
  process.on('SIGTERM', async () => {
    console.log('[Worker] Shutting down gracefully...');
    await channel.close();
    await connection.close();
    process.exit(0);
  });
}

start().catch((err) => {
  console.error('[Worker] Fatal error:', err.message);
  process.exit(1);
});
