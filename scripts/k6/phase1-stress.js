// ============================================
// k6 Stress Test — Phase 1 (Naive)
// ============================================
//
// 🎯 GOAL: Prove the race condition exists.
//    With 100 stock and 1000 users, you should
//    see WAY more than 100 orders created.
//
// 📊 EXPECTED RESULTS:
//    - Orders created: 150-300+ (overselling!)
//    - Stock in DB: Negative number
//    - Many 200 responses (all think they succeeded)
//    - High latency under load (DB overwhelmed)
//
// 🏃 HOW TO RUN:
//    1. Start system: PHASE=1 docker compose up --build
//    2. Reset state: curl -X POST http://localhost:3000/reset
//    3. Run test:    k6 run scripts/k6/phase1-stress.js
//    4. Check:       curl http://localhost:3000/stats
//
// ============================================

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

// Custom metrics to track
const successOrders = new Counter('successful_orders');
const failedOrders = new Counter('failed_orders');
const orderLatency = new Trend('order_latency');

export const options = {
  // Ramp up to 1000 users over 10 seconds
  stages: [
    { duration: '2s', target: 200 },   // Warm up
    { duration: '5s', target: 1000 },   // Full blast
    { duration: '3s', target: 1000 },   // Sustain
  ],
  thresholds: {
    // We EXPECT these to fail in Phase 1!
    // That's the whole point.
    http_req_duration: ['p(95)<2000'], // 95th percentile under 2s
  },
};

export default function () {
  const url = 'http://localhost:3000/buy';

  const params = {
    headers: {
      'Content-Type': 'application/json',
      'X-User-Id': `user-${__VU}`, // Virtual User ID
    },
  };

  const res = http.post(url, null, params);
  orderLatency.add(res.timings.duration);

  check(res, {
    'status is 200 or 400': (r) => r.status === 200 || r.status === 400,
  });

  if (res.status === 200) {
    successOrders.add(1);
  } else {
    failedOrders.add(1);
  }
}

export function handleSummary(data) {
  const success = data.metrics.successful_orders?.values?.count || 0;
  const failed = data.metrics.failed_orders?.values?.count || 0;

  console.log('\n========================================');
  console.log('  PHASE 1 RESULTS');
  console.log('========================================');
  console.log(`  Successful orders: ${success}`);
  console.log(`  Failed orders:     ${failed}`);
  console.log(`  Total requests:    ${success + failed}`);
  console.log('');
  if (success > 100) {
    console.log('  ⚠️  OVERSELLING DETECTED!');
    console.log(`  Expected max: 100 orders`);
    console.log(`  Actually got: ${success} orders`);
    console.log('  This is the race condition in action.');
  }
  console.log('========================================\n');

  return {};
}
