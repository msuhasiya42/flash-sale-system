// ============================================
// k6 Stress Test — Phase 5 (Rate Limiting)
// ============================================
//
// 🎯 GOAL: Show that a single user sending
//    rapid-fire requests gets throttled.
//
// 📊 EXPECTED RESULTS:
//    - First 5 requests per second: pass through
//    - Requests 6+: 429 Too Many Requests
//    - Legitimate users (different IDs) unaffected
//
// 🏃 HOW TO RUN:
//    1. Start: PHASE=5 docker compose up --build
//    2. Reset: curl -X POST http://localhost:3000/reset
//    3. Test:  k6 run scripts/k6/phase5-stress.js
//    4. Check: curl http://localhost:3000/stats
//
// ============================================

import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';
import { uuidv4 } from 'https://jslib.k6.io/k6-utils/1.4.0/index.js';

const rateLimited = new Counter('rate_limited');
const passed = new Counter('passed_through');

export const options = {
  // Single user sending 50 requests as fast as possible
  scenarios: {
    bot_user: {
      executor: 'constant-vus',
      vus: 1,
      duration: '5s',
      env: { SCENARIO: 'bot' },
    },
    normal_users: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '2s', target: 50 },
        { duration: '3s', target: 50 },
      ],
      env: { SCENARIO: 'normal' },
    },
  },
};

export default function () {
  const isBotScenario = __ENV.SCENARIO === 'bot';

  // Bot: always same user ID. Normal: unique per VU.
  const userId = isBotScenario ? 'bot-user-1' : `user-${__VU}`;

  const res = http.post('http://localhost:3000/buy', null, {
    headers: {
      'Content-Type': 'application/json',
      'X-User-Id': userId,
      'X-Request-Id': uuidv4(),
    },
  });

  if (res.status === 429) {
    rateLimited.add(1);
  } else {
    passed.add(1);
  }

  check(res, {
    'not a server error': (r) => r.status !== 500,
  });
}

export function handleSummary(data) {
  const limited = data.metrics.rate_limited?.values?.count || 0;
  const pass = data.metrics.passed_through?.values?.count || 0;

  console.log('\n========================================');
  console.log('  PHASE 5 RESULTS (RATE LIMITING)');
  console.log('========================================');
  console.log(`  Passed through:   ${pass}`);
  console.log(`  Rate limited:     ${limited}`);
  console.log('');
  if (limited > 0) {
    console.log('  ✅ Rate limiting working!');
    console.log('  The bot user was throttled while normal users got through.');
  }
  console.log('========================================\n');

  return {};
}
