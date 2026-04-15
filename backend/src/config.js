// ============================================
// Configuration
// ============================================
// All config comes from environment variables.
// Docker Compose sets these; for local dev,
// you can use defaults.
// ============================================

module.exports = {
  port: parseInt(process.env.PORT) || 3000,
  phase: parseInt(process.env.PHASE) || 1,

  db: {
    connectionString: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/flashsale',
  },

  redis: {
    url: process.env.REDIS_URL || 'redis://localhost:6379',
  },

  rabbitmq: {
    url: process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672',
    orderQueue: 'orders',
  },

  // Product we're selling in the flash sale
  productId: 1,
  initialStock: 100,

  // Rate limiting (Phase 5)
  rateLimit: {
    maxRequests: 5,   // per window
    windowSeconds: 1, // 1-second window
  },

  // Waiting room (Phase 6)
  waitingRoom: {
    maxActive: 50,       // max users who can buy simultaneously
    tokenTtlSeconds: 300, // token valid for 5 minutes
  },
};
