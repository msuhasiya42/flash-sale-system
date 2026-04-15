// ============================================
// k6 Stress Test — Phase 2 (Redis DECR)
// ============================================
//
// 🎯 GOAL: Prove Redis DECR fixes overselling.
//    Same 1000 users, but now exactly 100 orders.
//
// 📊 EXPECTED RESULTS:
//    - Orders created: Exactly 100
//    - Stock in DB: 0
//    - Redis stock: 0
//    - 100 x 200 responses, rest are 400 (out of stock)
//    - Lower latency than Phase 1 (Redis is faster)
//
// 🏃 HOW TO RUN:
//    1. Start: PHASE=2 docker compose up --build
//    2. Reset: curl -X POST http://localhost:3000/reset
//    3. Test:  k6 run scripts/k6/phase2-stress.js
//    4. Check: curl http://localhost:3000/stats
//
// ============================================

import http from 'k6/http';
import { check } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const successOrders = new Counter('successful_orders');
const failedOrders = new Counter('failed_orders');
const orderLatency = new Trend('order_latency');

export const options = {
  stages: [
    { duration: '2s', target: 200 },
    { duration: '5s', target: 1000 },
    { duration: '3s', target: 1000 },
  ],
  thresholds: {
    http_req_duration: ['p(95)<1000'],
  },
};

export default function () {
  const res = http.post('http://localhost:3000/buy', null, {
    headers: {
      'Content-Type': 'application/json',
      'X-User-Id': `user-${__VU}`,
    },
  });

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
  console.log('  PHASE 2 RESULTS');
  console.log('========================================');
  console.log(`  Successful orders: ${success}`);
  console.log(`  Failed orders:     ${failed}`);
  console.log(`  Total requests:    ${success + failed}`);
  console.log('');
  if (success === 100) {
    console.log('  ✅ PERFECT! Exactly 100 orders.');
    console.log('  Redis DECR eliminated the race condition.');
  } else if (success > 100) {
    console.log('  ⚠️ Still overselling — something is wrong.');
  } else {
    console.log(`  ℹ️  ${success} orders (some may have failed due to DB errors).`);
  }
  console.log('========================================\n');

  return {};
}
