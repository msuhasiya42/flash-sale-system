# Flash Sale System — A Production Scaling Learning Project

## What Is This?

A hands-on project that teaches you how real-world systems **break under load** and how to **fix them step by step**. You'll build a flash sale backend, stress test it with 1000 users, watch it fail, then upgrade it through 6 phases — each solving a real production problem.

By the end, you'll understand: race conditions, atomic operations, message queues, idempotency, rate limiting, and virtual waiting rooms.

---

## Architecture Overview

```
Phase 1 (Naive):
  User → API → PostgreSQL
  (Breaks: race conditions, overselling)

Phase 2 (Redis):
  User → API → Redis DECR → PostgreSQL
  (Fixed: no overselling. Still slow under extreme load)

Phase 3 (Queue):
  User → API → Redis DECR → RabbitMQ → Worker → PostgreSQL
  (Fixed: DB protected. API is fast)

Phase 4 (Idempotency):
  User → API → Redis dedup check → Redis DECR → RabbitMQ → Worker → PostgreSQL
  (Fixed: duplicate requests rejected)

Phase 5 (Rate Limit):
  User → Rate Limiter → API → Redis dedup → Redis DECR → RabbitMQ → Worker → DB
  (Fixed: abusive users throttled)

Phase 6 (Waiting Room):
  User → Waiting Room → Rate Limiter → API → Redis dedup → Redis DECR → Queue → Worker → DB
  (Fixed: controlled entry, orderly queue)
```

---

## Quick Start

### Prerequisites

- Docker & Docker Compose
- k6 load testing tool (`brew install k6` on macOS)

### Run a Phase

```bash
# Phase 1 (Naive — will oversell)
PHASE=1 docker compose up --build

# Phase 2 (Redis — fixes overselling)
PHASE=2 docker compose up --build

# Phase 3 (Queue — protects DB)
PHASE=3 docker compose up --build

# Phase 4 (Idempotency — rejects duplicates)
PHASE=4 docker compose up --build

# Phase 5 (Rate limiting — throttles abuse)
PHASE=5 docker compose up --build

# Phase 6 (Waiting room — controlled entry)
PHASE=6 docker compose up --build
```

### Reset Between Tests

```bash
# Option A: API endpoint
curl -X POST http://localhost:3000/reset

# Option B: Script
chmod +x scripts/reset.sh
./scripts/reset.sh
```

### Run Stress Tests

```bash
# Reset first!
curl -X POST http://localhost:3000/reset

# Then run the matching k6 script
k6 run scripts/k6/phase1-stress.js
k6 run scripts/k6/phase2-stress.js
k6 run scripts/k6/phase3-stress.js
k6 run scripts/k6/phase4-stress.js
k6 run scripts/k6/phase5-stress.js
k6 run scripts/k6/phase6-stress.js

# Check results
curl http://localhost:3000/stats
```

---

## Phase-by-Phase Guide

### Phase 1: Naive Implementation (Intentionally Bad)

**The Problem:** You have 100 items in stock. 1000 users click "Buy" at the same time.

**The Code Does:**
1. Read stock from database
2. If stock > 0, decrease stock by 1
3. Create an order

**What Goes Wrong:**
This is a classic **TOCTOU** (Time of Check, Time of Use) race condition:

```
Time →
User A:  READ stock=5  →  (waiting)  →  UPDATE stock=4  ✅
User B:  READ stock=5  →  UPDATE stock=4  ✅
         ↑ Both read 5! Both think they can buy!
```

With 1000 concurrent users, you'll see **150-300+ orders** for only 100 items. Stock goes negative.

**Stress Test Results:**
| Metric | Expected |
|--------|----------|
| Orders created | 150-300+ |
| Final stock | Negative |
| Overselling? | YES |

**When This Happens In Real Life:**
- Any e-commerce site without proper concurrency handling
- Event ticketing systems
- Limited-edition product drops

---

### Phase 2: Redis Atomic DECR

**What Changed:** Instead of reading stock from PostgreSQL, we use Redis `DECR`.

**Why This Works:**
Redis is **single-threaded**. The `DECR` command reads, decrements, and returns the new value as **one atomic operation**. No two commands can interleave.

```
Time →
User A:  DECR → gets 99  ✅  (proceed)
User B:  DECR → gets 98  ✅  (proceed)
...
User 100: DECR → gets 0  ✅  (last one!)
User 101: DECR → gets -1 ❌  (rejected, INCR to undo)
```

**Key Insight:** Exactly 100 users succeed. The 101st gets -1 and is rejected.

**What's Still Bad:**
Every successful request still writes directly to PostgreSQL. Under extreme load, the DB becomes the bottleneck — connections exhaust, queries queue up, latency spikes.

**Stress Test Results:**
| Metric | Expected |
|--------|----------|
| Orders created | Exactly 100 |
| Final stock | 0 |
| Overselling? | NO |

---

### Phase 3: Message Queue (RabbitMQ)

**What Changed:** The API no longer writes to PostgreSQL. Instead, it publishes a message to RabbitMQ. A separate **worker** process reads from the queue and writes to the DB.

**The Restaurant Analogy:**
- **Waiter** (API): Takes your order quickly, writes it on a ticket
- **Kitchen rail** (RabbitMQ): Holds the order tickets
- **Chef** (Worker): Cooks at their own pace, never overwhelmed

**Why This Matters:**
- API response time drops from ~50-100ms to ~2-5ms
- If 10,000 requests come in 1 second, the queue absorbs them
- The worker processes at whatever rate the DB can handle
- If the worker crashes, messages stay in the queue (durable)

**Trade-off:**
The API returns `202 Accepted` instead of `200 OK`. The order is confirmed but not yet in the database. The client needs to handle this async model (poll for status, webhooks, etc.).

**Stress Test Results:**
| Metric | Expected |
|--------|----------|
| API latency | ~2-5ms (way faster!) |
| Orders (after worker finishes) | Exactly 100 |
| DB load during spike | Minimal |

---

### Phase 4: Idempotency

**The Problem:**
User clicks "Buy", network glitches, browser retries. Without idempotency, they get charged twice.

**The Fix:**
The CLIENT sends a unique `X-Request-Id` header. Before processing, the API checks Redis: "Have I seen this ID before?"

```
Request 1: X-Request-Id: abc-123  → New! Process it. → 202
Request 2: X-Request-Id: abc-123  → Seen it! → 409 Conflict
```

**Key Insight:**
The **client** generates the ID. If they retry, they send the **same** ID. That's how the server knows it's a duplicate.

**Real-World Usage:**
- Stripe: `Idempotency-Key` header on every payment API call
- PayPal: `X-PayPal-Request-Id`
- AWS: `ClientToken` parameter

**Test It Manually:**
```bash
# First request — succeeds
curl -X POST http://localhost:3000/buy \
  -H "X-User-Id: user-1" \
  -H "X-Request-Id: my-unique-id-123"

# Retry — rejected as duplicate
curl -X POST http://localhost:3000/buy \
  -H "X-User-Id: user-1" \
  -H "X-Request-Id: my-unique-id-123"
```

---

### Phase 5: Rate Limiting

**The Problem:**
Even with all the above, a single bot can send 10,000 requests/second and hog all the stock before real users get a chance.

**The Fix:**
A Redis counter per user, reset every second. If a user exceeds 5 requests/second → 429 Too Many Requests.

**Per-User vs Global:**
- **Global** (100 req/s total): One bot eats all 100 slots. Legitimate users blocked.
- **Per-User** (5 req/s per user): Bot is throttled. Legitimate users unaffected.

**How It Works (Fixed Window Counter):**
```
Second 1:  INCR user-1 → 1  (pass)
           INCR user-1 → 2  (pass)
           INCR user-1 → 3  (pass)
           INCR user-1 → 4  (pass)
           INCR user-1 → 5  (pass)
           INCR user-1 → 6  (BLOCKED! 429)
Second 2:  Key expires. Counter resets to 0.
```

---

### Phase 6: Waiting Room

**The Problem:**
During a flash sale, millions of users hit the site simultaneously. Even with rate limiting, the sheer number of users can overwhelm the system.

**The Fix:**
A virtual queue. Users join the waiting room first, get a token, and only "active" tokens (limited to 50 at a time) can access the buy endpoint.

**How It Works:**
1. `POST /waiting-room/join` → "You are #342 in line"
2. When your position reaches the active window → token becomes "active"
3. `POST /buy` with active token → success
4. After buying, your slot opens for the next person

**Real-World Examples:**
- **Ticketmaster:** "You are #4,521 in the queue"
- **Nike SNKRS:** Random draw before purchase
- **AWS Console:** Throttles during outages
- **Government websites:** Virtual queues during tax season

**Test It Manually:**
```bash
# Join the waiting room
curl -X POST http://localhost:3000/waiting-room/join \
  -H "X-User-Id: user-1"
# Returns: { token: "...", status: "active", position: 1 }

# Buy with your token
curl -X POST http://localhost:3000/buy \
  -H "X-User-Id: user-1" \
  -H "X-Request-Id: $(uuidgen)" \
  -H "X-Room-Token: YOUR_TOKEN_HERE"
```

---

## Useful Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/buy` | POST | Purchase endpoint (behavior depends on PHASE) |
| `/health` | GET | Health check + current phase |
| `/stats` | GET | Current stock, order count, Redis stock |
| `/metrics` | GET | Request/success/failure counters |
| `/reset` | POST | Reset stock to 100, clear all orders |
| `/waiting-room/join` | POST | Join waiting room (Phase 6 only) |
| `/waiting-room/status` | GET | Check your position (Phase 6 only) |

## Headers

| Header | Required | Used In | Description |
|--------|----------|---------|-------------|
| `X-User-Id` | No | All | User identifier (defaults to "anonymous") |
| `X-Request-Id` | Phase 4+ | Phase 4+ | Idempotency key (client-generated) |
| `X-Room-Token` | Phase 6 | Phase 6 | Waiting room token |

---

## Infrastructure

| Service | Port | Purpose |
|---------|------|---------|
| Backend API | 3000 | Express server |
| PostgreSQL | 5432 | Order storage |
| Redis | 6379 | Atomic ops, caching, rate limiting |
| RabbitMQ | 5672 | Message queue |
| RabbitMQ UI | 15672 | Queue management (guest/guest) |

---

## Summary: When to Use Each Solution

| Problem | Solution | Real-World Scenario |
|---------|----------|-------------------|
| Race conditions | Atomic operations (Redis DECR) | Any shared counter or inventory |
| DB overload | Message queue (RabbitMQ/Kafka) | High-write workloads, event processing |
| Duplicate requests | Idempotency keys | Payment processing, form submissions |
| Abusive users | Rate limiting | Public APIs, login endpoints |
| Traffic spikes | Waiting room / queue | Flash sales, ticket drops, launches |

## Trade-offs

| Approach | Pro | Con |
|----------|-----|-----|
| Redis DECR | Simple, fast, no overselling | Single point of failure (Redis) |
| Message Queue | DB protected, async processing | Eventual consistency, more complex |
| Idempotency | Safe retries, no duplicates | Requires client cooperation (send ID) |
| Rate Limiting | Prevents abuse | Legitimate power users affected |
| Waiting Room | Orderly, fair, user-friendly | Complex to implement, adds latency |
