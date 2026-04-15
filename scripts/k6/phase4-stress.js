// ============================================
// k6 Stress Test — Phase 4 (Idempotency)
// ============================================
//
// 🎯 GOAL: Show that duplicate requests are rejected.
//    We intentionally send the SAME request ID twice
//    to simulate network retries.
//
// 📊 EXPECTED RESULTS:
//    - First request with an ID: 202 Accepted
//    - Second request with same ID: 409 Conflict
//    - Total unique orders: ≤ 100
//
// 🏃 HOW TO RUN:
//    1. Start: PHASE=4 docker compose up --build
//    2. Reset: curl -X POST http://localhost:3000/reset
//    3. Test:  k6 run scripts/k6/phase4-stress.js
//    4. Check: curl http://localhost:3000/stats
//
// ============================================

import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

const accepted = new Counter('accepted');
const duplicates = new Counter('duplicates');
const outOfStock = new Counter('out_of_stock');

export const options = {
  // Fewer VUs but each sends the same request twice (simulating retry)
  stages: [
    { duration: '2s', target: 100 },
    { duration: '5s', target: 500 },
    { duration: '3s', target: 500 },
  ],
};

export default function () {
  // Use the same request ID for two requests (simulate retry)
  const requestId = `req-${__VU}-${__ITER}`;

  const params = {
    headers: {
      'Content-Type': 'application/json',
      'X-User-Id': `user-${__VU}`,
      'X-Request-Id': requestId,
    },
  };

  // First attempt
  const res1 = http.post('http://localhost:3000/buy', null, params);

  // "Retry" — same request ID
  const res2 = http.post('http://localhost:3000/buy', null, params);

  if (res1.status === 202) accepted.add(1);
  if (res1.status === 400) outOfStock.add(1);
  if (res2.status === 409) duplicates.add(1);

  check(res2, {
    'retry was rejected as duplicate': (r) => r.status === 409 || r.status === 400,
  });
}

export function handleSummary(data) {
  const acc = data.metrics.accepted?.values?.count || 0;
  const dup = data.metrics.duplicates?.values?.count || 0;
  const oos = data.metrics.out_of_stock?.values?.count || 0;

  console.log('\n========================================');
  console.log('  PHASE 4 RESULTS (IDEMPOTENCY)');
  console.log('========================================');
  console.log(`  Accepted (first attempt): ${acc}`);
  console.log(`  Duplicates rejected:      ${dup}`);
  console.log(`  Out of stock:             ${oos}`);
  console.log('');
  if (dup > 0) {
    console.log('  ✅ Idempotency working! Retries were caught.');
  }
  console.log('========================================\n');

  return {};
}
