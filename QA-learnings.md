# Flash Sale System — My Questions & Learnings

All the doubts I had while building this project and the clear answers that helped me understand.

---

## Q1: What exactly changed between Phase 1 and Phase 2, and how did it fix the problem?

### The Problem (Phase 1 — `backend/src/phases/phase1.js`)

Phase 1 does a **read-then-write** pattern:

```js
// Step 1: READ stock from database
const result = await db.query('SELECT stock FROM products WHERE id = $1', [productId]);
const stock = result.rows[0].stock;  // e.g. stock = 80

// Step 2: CHECK
if (stock <= 0) return "Out of stock";

// Step 3: WRITE back using the stale value
await db.query('UPDATE products SET stock = $1', [stock - 1]);  // writes 79

// Step 4: CREATE order
await db.query('INSERT INTO orders ...');
```

With ONE user, this is fine. With 1000 concurrent users, it breaks:

```
Time →
Request A:  SELECT stock → 80     UPDATE stock = 79    INSERT order ✅
Request B:  SELECT stock → 80     UPDATE stock = 79    INSERT order ✅
Request C:  SELECT stock → 80     UPDATE stock = 79    INSERT order ✅
                          ↑
            All three read 80 at the same instant!
            All three write 79 back.
            3 orders, but stock only dropped by 1.
```

This is called **TOCTOU** — Time of Check, Time of Use. The value is **stale** by the time you use it. This is the exact same bug that happens in ORMs when you load a model, modify it in memory, and save it back.

**Stress test result: 289 orders for 100 items. Oversold by 189.**

### The Fix (Phase 2 — `backend/src/phases/phase2.js`)

ONE line changed the game:

```js
const newStock = await redis.decr(`product:${config.productId}:stock`);
```

**Why this works:** Redis is **single-threaded**. The `DECR` command does three things as ONE unbreakable atomic operation:
1. Read the current value
2. Subtract 1
3. Return the new value

No other command can sneak in between steps 1 and 3.

```
Time →
Request A:  DECR → gets 99   (stock is now 99 in Redis)
Request B:  DECR → gets 98   (stock is now 98)
Request C:  DECR → gets 97   (stock is now 97)
...
Request 100: DECR → gets 0   (last one!)
Request 101: DECR → gets -1  → REJECTED! (undo with INCR)
```

Every request gets a **unique** decremented value. Impossible to get the same number twice. Exactly 100 orders, zero overselling.

### Why not just fix the SQL with row locking?

You could use `SELECT ... FOR UPDATE` in PostgreSQL. But:

| Approach | Speed per request | Under 1000 concurrent users |
|----------|------------------|-----------------------------|
| PostgreSQL row lock | ~5-50ms | Requests queue up waiting for lock. Slow. |
| Redis DECR | ~0.1ms | No locking needed. Atomic by design. **50x faster.** |

Redis is in-memory (no disk I/O). PostgreSQL writes to disk. That's the speed difference.

**Stress test result: Exactly 100 orders. 94,530 total requests handled (vs 63,951 in Phase 1 — 50% more throughput).**

---

## Q2: Where can I see that the queue processed messages? How do I know the worker completed its job?

### The Problem

In Phase 3, the API returns `202 Accepted` instantly and publishes a message to RabbitMQ. But I couldn't see:
- Did the message actually reach the queue?
- Did the worker pick it up?
- Did the DB write succeed?

### How to see it

**1. Worker Logs (the queue consumer):**

```bash
docker logs flash-sale-worker
```

Output:
```
[Worker] Waiting for messages...
[Worker] Processed 10 orders (0 errors)
[Worker] Processed 20 orders (0 errors)
...
[Worker] Processed 100 orders (0 errors)
```

The worker logs every 10 orders it processes. "0 errors" means every message was consumed from the queue and written to the DB successfully.

**2. RabbitMQ Management UI:**

Open `http://localhost:15672` (login: guest / guest), go to "Queues" tab → click "orders":

- **Queued messages graph**: Shows messages waiting in the queue over time. A spike means messages arrived faster than the worker could process. Flat at 0 means the worker keeps up.
- **Message rates graph**: Shows publish rate (API → queue) and consume rate (queue → worker). During a stress test you'll see a spike in the publish rate.
- **Ready**: Messages waiting to be picked up by a worker
- **Unacked**: Messages a worker grabbed but hasn't confirmed (ACK'd) yet
- **Consumers: 1**: Our single worker process connected
- **Consumer capacity: 100%**: Worker isn't falling behind

**3. Check DB state after worker finishes:**

```bash
curl http://localhost:3000/stats
```

If `totalOrders` matches the number of accepted requests and `dbStock` is correct, the worker did its job.

### The Full Pipeline for ONE Request

```
User sends POST /buy
    │
    ▼
┌─────────── API Server ───────────┐
│ 1. Redis DECR → stock = 79       │  ← 0.1ms
│ 2. Publish to RabbitMQ queue     │  ← 0.5ms
│ 3. Return 202 "accepted"         │  ← 0.4ms
└──────────────────────────────────┘
    Total: ~1ms. User gets response HERE.

    ───── async boundary ─────

┌─────────── Worker ───────────────┐
│ 4. Consume message from queue    │
│ 5. INSERT INTO orders            │  ← ~5ms
│ 6. UPDATE products stock         │  ← ~3ms
│ 7. ACK message (remove from Q)   │
└──────────────────────────────────┘
    Total: ~10ms. User doesn't wait for this.
```

The user waited 1ms. The DB work took 10ms but happened in the background. The queue is the **shock absorber** — it absorbs traffic spikes and lets the DB process at its own pace.

---

## Q3: How does rate limiting work? Is it based on IP? What's the criteria, and when can a user send a valid request again?

### How we identify the user

In `backend/src/middleware/rateLimiter.js`, line 24:

```js
const userId = req.headers['x-user-id'] || req.ip;
```

**Priority:**
1. `X-User-Id` header — if the client sends it (our k6 tests do)
2. `req.ip` — falls back to IP address if no header

In a real production system, you'd use:
- **Authenticated users**: user ID or API key from auth token
- **Anonymous users**: IP address (fallback)
- **API clients**: API key in the header

### The Redis key structure

Each user gets their OWN counter in Redis:

```
ratelimit:bot-user-1    → 6  (over limit!)
ratelimit:legit-user-5  → 2  (fine)
ratelimit:192.168.1.50  → 1  (fine)
```

That's why a bot gets blocked but other users don't — they have separate counters.

### How the counter works (Fixed Window algorithm)

```js
const count = await redis.incr(key);        // Atomic increment. Creates key with value 1 if new.
if (count === 1) {
  await redis.expire(key, 1);               // First request: start a 1-second window
}
if (count > 5) return 429;                  // Over 5 in this window: BLOCKED
```

### Timeline — when can the user send again?

```
Time 0.0s:  INCR → count=1 → EXPIRE 1s → PASS ✅
Time 0.1s:  INCR → count=2 → PASS ✅
Time 0.2s:  INCR → count=3 → PASS ✅
Time 0.3s:  INCR → count=4 → PASS ✅
Time 0.4s:  INCR → count=5 → PASS ✅  (limit reached)
Time 0.5s:  INCR → count=6 → BLOCKED 🛑 429
Time 0.6s:  INCR → count=7 → BLOCKED 🛑 429
...
Time 1.0s:  ⏰ Redis key EXPIRES. Counter deleted.
Time 1.0s:  INCR → count=1 → EXPIRE 1s → PASS ✅  ← Fresh window!
```

**Answer: The user can send again after the 1-second window expires.** The Redis key auto-deletes (TTL), counter resets to 0.

### Config (backend/src/config.js)

```js
rateLimit: {
  maxRequests: 5,     // 5 requests allowed
  windowSeconds: 1,   // per 1-second window
}
```

### Per-User vs Global rate limiting

- **Global** (100 req/s total): One bot eats all 100 slots. Legitimate users starve.
- **Per-User** (5 req/s per user): Bot is throttled to 5/s. Legitimate users completely unaffected.

### One gotcha — window boundary burst

```
Time 0.9s: 5 requests (window 1) → all pass
Time 1.0s: window expires, counter resets
Time 1.1s: 5 requests (window 2) → all pass
```

That's 10 requests in 0.2 seconds — double the intended limit! This happens at window boundaries. More advanced algorithms (sliding window, token bucket) fix this, but the simple version works fine for flash sales.

**Stress test result: Out of 50,167 requests in 5 seconds, only 1,134 passed through (2.3%). The bot user was throttled to 5/sec while 50 legitimate users flowed through normally.**

---

## Q4: How does the waiting room decide which token is valid, which is not, whether the user sent a token, and if it's time to serve that token?

### The Token Lifecycle

**Step A: User joins the waiting room (`POST /waiting-room/join`)**

Three things happen in `backend/src/phases/phase6.js`:

```js
// 1. Generate unique token
const token = uuidv4();  // e.g. "5bbc6f1d-32d0-4b4c-9807-7bf05bbcb349"

// 2. Add to sorted queue (score = timestamp for FIFO ordering)
await redis.zadd('waiting_room', Date.now(), token);

// 3. Check position
const position = await redis.zrank('waiting_room', token);  // 0-based index

if (position < 50) {
  // Under the limit → ACTIVE (can buy now)
  await redis.set(`token:${token}`, '{"status":"active"}', 'EX', 300);
} else {
  // Over the limit → WAITING (must wait in line)
  await redis.set(`token:${token}`, '{"status":"waiting"}', 'EX', 300);
}
```

Redis now has two things per user:
```
waiting_room (sorted set):    token → position in queue (ordered by timestamp)
token:{uuid} (string):        {"userId":"user-1","status":"active"}  (expires in 300s)
```

**Step B: User tries to buy (`POST /buy`)**

The `waitingRoom` middleware in `backend/src/middleware/waitingRoom.js` runs this decision tree:

```
POST /buy with X-Room-Token header
  │
  ├── No X-Room-Token header?
  │     → 403 "Join the waiting room first"
  │
  ├── redis.get(`token:${token}`) returns null?
  │     → Token doesn't exist in Redis
  │     → Either: never issued, expired (300s TTL), or already consumed after purchase
  │     → 403 "Token expired or invalid"
  │
  ├── parsed.status === "waiting"?
  │     → Token exists but user hasn't reached the front yet
  │     → 403 "Not your turn yet"
  │
  └── parsed.status === "active"?
        → Valid token AND it's their turn
        → Proceed to buy logic ✅
```

**Step C: After successful purchase — token consumed**

```js
// In the buy handler (phase6.js)
await redis.zrem('waiting_room', roomToken);   // Remove from sorted set queue
await redis.del(`token:${roomToken}`);          // Delete the token data
```

The token is **destroyed**. Two things happen:
1. Any future request with this token → "expired or invalid"
2. Everyone behind in the queue shifts forward by one position

**Step D: Waiting users get promoted**

When a waiting user checks `/waiting-room/status`:

```js
const position = await redis.zrank('waiting_room', token);

if (parsed.status === 'waiting' && position < 50) {
  // Someone ahead bought and left! We moved up!
  parsed.status = 'active';  // PROMOTED!
  await redis.set(`token:${token}`, JSON.stringify(parsed), 'EX', 300);
}
```

### Full Lifecycle Visualized

```
Time 0s:   50 users join → all get status: "active"
           User 51 joins → status: "waiting", position: 51

Time 5s:   User 1 buys successfully
           → User 1's token DELETED from Redis
           → Sorted set shifts: everyone moves up by 1
           → User 51 is now at position 50

Time 6s:   User 51 checks /waiting-room/status
           → ZRANK returns 50 → that's < maxActive (50)!
           → Status promoted: "waiting" → "active" 🟢
           → User 51 can now buy!

Time 300s: Any unused tokens auto-expire (Redis TTL)
           → Abandoned slots naturally free up
```

### Proven in live test:

```
1. User 51 joins    → "waiting", position 51        🔴 Can't buy
2. User 51 tries    → "Not your turn yet"            🔴 Blocked
3. User 1 buys      → Token consumed, slot freed      ✅
4. User 51 checks   → position dropped from 51 → 50
                     → status promoted to "active"!   🟢
5. User 51 buys     → "Order accepted"                🟢 Success!
```

### Real-world examples of this pattern:
- **Ticketmaster**: "You are #4,521 in the queue"
- **Nike SNKRS**: Random draw before purchase window opens
- **AWS Console**: Throttles during outages with a queue page
- **Government websites**: Virtual queues during tax season

---

## Summary: What Each Phase Taught Me

| Phase | Problem | Solution | Key Code | Real-World Use |
|-------|---------|----------|----------|---------------|
| 1 | Race condition (overselling) | — | Read-then-write is broken | Every beginner's first bug |
| 2 | Race condition | Redis atomic DECR | `redis.decr(key)` | Any shared counter/inventory |
| 3 | DB overwhelmed by traffic spikes | Message queue (RabbitMQ) | `queue.publish(msg)` + Worker | High-write workloads |
| 4 | Duplicate requests (double-click) | Idempotency key in Redis | `redis.set(key, val, 'NX')` | Payment processing |
| 5 | Abusive users / bots | Per-user rate limiting | `redis.incr(key)` + EXPIRE | Public APIs |
| 6 | Too many simultaneous users | Waiting room / virtual queue | Redis sorted set + tokens | Flash sales, ticket drops |

## Key Redis Commands I Learned

| Command | What it does | Used in |
|---------|-------------|---------|
| `DECR key` | Atomic decrement, returns new value | Phase 2: stock check |
| `INCR key` | Atomic increment, returns new value | Phase 5: rate limit counter |
| `SET key val EX ttl NX` | Set only if not exists, with expiry | Phase 4: idempotency check |
| `EXPIRE key seconds` | Auto-delete key after N seconds | Phase 5: rate limit window reset |
| `ZADD set score member` | Add to sorted set with score | Phase 6: waiting room queue |
| `ZRANK set member` | Get position in sorted set | Phase 6: check queue position |
| `ZREM set member` | Remove from sorted set | Phase 6: free slot after purchase |

The common thread: **Redis is single-threaded, so every command is atomic.** That's the superpower that makes all of this work.
