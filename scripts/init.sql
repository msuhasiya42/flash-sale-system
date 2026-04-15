-- ============================================
-- Flash Sale System - Database Schema
-- ============================================
-- This schema is intentionally simple.
-- The focus is on how the APPLICATION layer
-- handles concurrency, not DB-level tricks.
-- ============================================

CREATE TABLE IF NOT EXISTS products (
    id SERIAL PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    stock INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS orders (
    id SERIAL PRIMARY KEY,
    product_id INTEGER REFERENCES products(id),
    user_id VARCHAR(255),
    request_id VARCHAR(255),
    status VARCHAR(50) DEFAULT 'confirmed',
    created_at TIMESTAMP DEFAULT NOW()
);

-- This unique index is our safety net for Phase 4 (idempotency).
-- If somehow a duplicate request_id slips through Redis,
-- the DB will reject it.
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_request_id
    ON orders(request_id)
    WHERE request_id IS NOT NULL;

-- Seed data: one product with 100 units in stock
INSERT INTO products (name, stock) VALUES ('Flash Sale Item', 100);
