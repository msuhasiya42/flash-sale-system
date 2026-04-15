// ============================================
// RabbitMQ Connection (Publisher Side)
// ============================================
// RabbitMQ takes longer to start than our app.
// We MUST retry connections, or the backend will
// crash on startup before RabbitMQ is ready.
//
// This is a real-world pattern: never assume
// dependent services are available immediately.
// ============================================

const amqp = require('amqplib');
const config = require('./config');

let channel = null;
let connection = null;

async function connect() {
  const maxRetries = 10;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      connection = await amqp.connect(config.rabbitmq.url);
      channel = await connection.createChannel();

      // Ensure the queue exists (idempotent operation)
      await channel.assertQueue(config.rabbitmq.orderQueue, {
        durable: true, // Queue survives RabbitMQ restart
      });

      // Prefetch = 1: worker only takes one message at a time.
      // This prevents a fast consumer from grabbing all messages
      // while other workers sit idle.
      await channel.prefetch(1);

      console.log('[RabbitMQ] Connected and queue asserted');
      return;
    } catch (err) {
      console.log(`[RabbitMQ] Connection attempt ${attempt}/${maxRetries} failed: ${err.message}`);
      if (attempt === maxRetries) throw err;
      // Wait before retry (exponential backoff)
      await new Promise((r) => setTimeout(r, attempt * 1000));
    }
  }
}

function getChannel() {
  return channel;
}

async function publish(message) {
  if (!channel) throw new Error('RabbitMQ channel not initialized');

  channel.sendToQueue(
    config.rabbitmq.orderQueue,
    Buffer.from(JSON.stringify(message)),
    { persistent: true } // Message survives RabbitMQ restart
  );
}

module.exports = { connect, getChannel, publish };
