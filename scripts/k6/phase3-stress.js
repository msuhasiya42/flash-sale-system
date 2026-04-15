// ============================================
// k6 Stress Test — Phase 3 (Queue)
// ============================================
//
// 🎯 GOAL: Show the API is now blazing fast
//    because it only hits Redis + RabbitMQ.
//    DB writes happen in the background worker.
//
// 📊 EXPECTED RESULTS:
//    - Orders created: Exactly 100 (after worker finishes)
//    - API responses: 202 Accepted (not 200)
//    - API latency: ~2-5ms (vs 50-100ms in Phase 1)
//    - DB not overwhelmed (worker processes steadily)
//
// 🏃 HOW TO RUN:
//    1. Start: PHASE=3 docker compose up --build
//    2. Reset: curl -X POST http://localhost:3000/reset
//    3. Test:  k6 run scripts/k6/phase3-stress.js
//    4. Wait:  sleep 5 (let worker finish processing)
//    5. Check: curl http://localhost:3000/stats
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
    // Should be much faster now — API only hits Redis + queue
    http_req_duration: ['p(95)<500'],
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
    // Phase 3 returns 202 (Accepted), not 200
    'status is 202 or 400': (r) => r.status === 202 || r.status === 400,
  });

  if (res.status === 202) {
    successOrders.add(1);
  } else {
    failedOrders.add(1);
  }
}

export function handleSummary(data) {
  const success = data.metrics.successful_orders?.values?.count || 0;
  const failed = data.metrics.failed_orders?.values?.count || 0;
  const p95 = data.metrics.order_latency?.values?.['p(95)']?.toFixed(1) || '?';

  console.log('\n========================================');
  console.log('  PHASE 3 RESULTS');
  console.log('========================================');
  console.log(`  Accepted orders:  ${success}`);
  console.log(`  Rejected (stock): ${failed}`);
  console.log(`  API p95 latency:  ${p95}ms`);
  console.log('');
  console.log('  📝 Note: Orders are processing in the background.');
  console.log('  Wait a few seconds, then check:');
  console.log('  curl http://localhost:3000/stats');
  console.log('========================================\n');

  return {};
}
