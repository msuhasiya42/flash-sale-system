# Flash Sale System

A hands-on project that teaches you how production systems **break under load** and how to **fix them step by step**.

You'll build a flash sale backend, stress test it with 1000 concurrent users, watch it oversell, then upgrade it through 6 phases — each solving a real-world scaling problem.

```
Phase 1:  100 items in stock.  1000 users.  289 orders created.  BROKEN.
Phase 2:  100 items in stock.  1000 users.  100 orders created.  FIXED.
```

---

## What You'll Learn

| Phase | Problem | Solution | Real-World Example |
|-------|---------|----------|--------------------|
| 1 | Race conditions cause overselling | — (intentionally broken) | Every beginner's first concurrency bug |
| 2 | Fix with atomic operations | Redis `DECR` | Inventory systems, counters |
| 3 | Database overwhelmed by traffic | Message queue (RabbitMQ) | Uber, Stripe event processing |
| 4 | Duplicate requests (double-click) | Idempotency keys | Stripe, PayPal payment APIs |
| 5 | Bots hogging all stock | Per-user rate limiting | GitHub API, Twitter API |
| 6 | Too many users at once | Virtual waiting room | Ticketmaster, Nike SNKRS |

---

## Tech Stack

- **Node.js + Express** — API server
- **PostgreSQL** — order storage
- **Redis** — atomic operations, rate limiting, idempotency, queue management
- **RabbitMQ** — message queue between API and database
- **k6** — load testing
- **Docker Compose** — one command to run everything

---

## Quick Start

### Prerequisites

- [Docker Desktop](https://www.docker.com/products/docker-desktop/)
- [k6](https://k6.io/docs/get-started/installation/) (`brew install k6` on macOS)

### Run

```bash
# Start with Phase 1 (the broken version)
PHASE=1 docker compose up --build

# In another terminal — stress test it
curl -X POST http://localhost:3000/reset
k6 run scripts/k6/phase1-stress.js

# Check the damage
curl http://localhost:3000/stats
# → { "totalOrders": 289, "dbStock": 0 }  ← oversold by 189!
```

```bash
# Now try Phase 2 (the fix)
PHASE=2 docker compose up --build

curl -X POST http://localhost:3000/reset
k6 run scripts/k6/phase2-stress.js

curl http://localhost:3000/stats
# → { "totalOrders": 100, "dbStock": 0 }  ← exactly right
```

### Try All Phases

```bash
PHASE=1 docker compose up --build   # Naive — will oversell
PHASE=2 docker compose up --build   # Redis DECR — fixes overselling
PHASE=3 docker compose up --build   # + RabbitMQ — protects database
PHASE=4 docker compose up --build   # + Idempotency — rejects duplicates
PHASE=5 docker compose up --build   # + Rate limiting — throttles bots
PHASE=6 docker compose up --build   # + Waiting room — controlled entry
```

Reset between tests:

```bash
curl -X POST http://localhost:3000/reset
```

---

## Architecture

```
Phase 1 (Breaks):
  User → API → PostgreSQL                          ← race condition here

Phase 2 (No overselling):
  User → API → Redis DECR → PostgreSQL

Phase 3 (DB protected):
  User → API → Redis DECR → RabbitMQ → Worker → PostgreSQL

Phase 4–6 (Production-grade):
  User → Waiting Room → Rate Limiter → Idempotency Check
       → Redis DECR → RabbitMQ → Worker → PostgreSQL
```

---

## Stress Test Results

All tests: 1000 concurrent users, 10 seconds, 100 items in stock.

| Phase | Total Requests | Orders Created | Oversold? | Throughput |
|-------|---------------|----------------|-----------|------------|
| 1 — Naive | 63,951 | **289** | **YES** | ~6.4K/s |
| 2 — Redis | 94,530 | 100 | No | ~9.4K/s |
| 3 — Queue | 96,551 | 100 | No | ~9.6K/s |
| 4 — Idempotent | 78,106 | 100 | No | ~7.8K/s |
| 5 — Rate Limited | 50,167 | 100 | No | ~10K/s |
| 6 — Waiting Room | 7,405 | 100 | No | ~740/s |

Phase 6 has the lowest throughput **on purpose** — it controls how many users can enter the system at a time, keeping everything calm.

---

## Project Structure

```
flash-sale-system/
├── backend/
│   └── src/
│       ├── index.js              # Express app, phase switching
│       ├── config.js             # Environment config
│       ├── db.js                 # PostgreSQL connection pool
│       ├── redis.js              # Redis client
│       ├── queue.js              # RabbitMQ publisher
│       ├── phases/
│       │   ├── phase1.js         # Naive (broken)
│       │   ├── phase2.js         # Redis atomic DECR
│       │   ├── phase3.js         # + Message queue
│       │   ├── phase4.js         # + Idempotency
│       │   ├── phase5.js         # + Rate limiting
│       │   └── phase6.js         # + Waiting room
│       └── middleware/
│           ├── rateLimiter.js    # Per-user throttling
│           └── waitingRoom.js    # Token validation
├── worker/
│   └── src/
│       └── index.js              # Queue consumer → DB writer
├── scripts/
│   ├── init.sql                  # DB schema + seed data
│   ├── reset.sh                  # Reset script
│   └── k6/                       # Stress tests for each phase
├── docker-compose.yml
├── doc.md                        # Detailed phase documentation
└── QA-learnings.md               # Q&A from building this project
```

---

## API Reference

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/buy` | POST | Purchase (behavior depends on PHASE) |
| `/health` | GET | Health check + current phase |
| `/stats` | GET | Current stock, order count |
| `/metrics` | GET | Request counters |
| `/reset` | POST | Reset to 100 stock, clear orders |
| `/waiting-room/join` | POST | Join the queue (Phase 6) |
| `/waiting-room/status` | GET | Check position (Phase 6) |

**Headers:**

| Header | Used In | Description |
|--------|---------|-------------|
| `X-User-Id` | All phases | User identifier |
| `X-Request-Id` | Phase 4+ | Idempotency key (client-generated) |
| `X-Room-Token` | Phase 6 | Waiting room token |

---

## Services

| Service | Port | UI |
|---------|------|----|
| Backend API | [localhost:3000](http://localhost:3000/health) | — |
| PostgreSQL | 5432 | — |
| Redis | 6379 | — |
| RabbitMQ | 5672 | [localhost:15672](http://localhost:15672) (guest/guest) |

---

## Key Concepts

**Redis DECR** — Atomic decrement. Single-threaded execution means no two commands can interleave. This is what makes it impossible to oversell.

**Message Queue** — Decouples the fast part (API) from the slow part (database). The API responds in 1ms, the DB write happens in the background.

**Idempotency** — The client sends a unique request ID. If the server has seen it before, it rejects the duplicate. This is how Stripe handles payment retries.

**Rate Limiting** — A Redis counter per user that expires every second. Simple but effective at stopping bots.

**Waiting Room** — A Redis sorted set acts as a FIFO queue. Only N users can be "active" at a time. When someone buys, the next person in line gets promoted.

---

## Further Reading

- [doc.md](doc.md) — Detailed explanation of each phase with diagrams
- [QA-learnings.md](QA-learnings.md) — Common questions and answers from building this project
- Each phase file has extensive comments explaining the "why" behind every line

---

Built as a learning project. Break it, fix it, understand it.
