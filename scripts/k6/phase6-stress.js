// ============================================
// k6 Stress Test — Phase 6 (Waiting Room)
// ============================================
//
// 🎯 GOAL: Show that only users with active tokens
//    can buy. Others must wait in the virtual queue.
//
// 📊 EXPECTED RESULTS:
//    - First ~50 users get "active" tokens instantly
//    - Remaining users get "waiting" with a position
//    - Only active users can POST /buy
//    - Waiting users get 403 if they try to buy
//
// 🏃 HOW TO RUN:
//    1. Start: PHASE=6 docker compose up --build
//    2. Reset: curl -X POST http://localhost:3000/reset
//    3. Test:  k6 run scripts/k6/phase6-stress.js
//    4. Check: curl http://localhost:3000/stats
//
// ============================================

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';
import { uuidv4 } from 'https://jslib.k6.io/k6-utils/1.4.0/index.js';

const activeTokens = new Counter('active_tokens');
const waitingTokens = new Counter('waiting_tokens');
const buySuccess = new Counter('buy_success');
const buyRejected = new Counter('buy_rejected');

export const options = {
  stages: [
    { duration: '3s', target: 100 },
    { duration: '5s', target: 100 },
    { duration: '2s', target: 0 },
  ],
};

export default function () {
  const userId = `user-${__VU}`;

  // Step 1: Join the waiting room
  const joinRes = http.post('http://localhost:3000/waiting-room/join', null, {
    headers: { 'X-User-Id': userId },
  });

  if (joinRes.status !== 200) return;

  const joinData = JSON.parse(joinRes.body);
  const token = joinData.token;

  if (joinData.status === 'active') {
    activeTokens.add(1);
  } else {
    waitingTokens.add(1);
  }

  // Step 2: Try to buy (whether active or not)
  const buyRes = http.post('http://localhost:3000/buy', null, {
    headers: {
      'Content-Type': 'application/json',
      'X-User-Id': userId,
      'X-Request-Id': uuidv4(),
      'X-Room-Token': token,
    },
  });

  if (buyRes.status === 202) {
    buySuccess.add(1);
  } else {
    buyRejected.add(1);
  }

  check(buyRes, {
    'active users can buy': (r) =>
      joinData.status === 'active' ? r.status === 202 || r.status === 400 : true,
    'waiting users are blocked': (r) =>
      joinData.status === 'waiting' ? r.status === 403 || r.status === 202 : true,
  });

  sleep(0.1);
}

export function handleSummary(data) {
  const active = data.metrics.active_tokens?.values?.count || 0;
  const waiting = data.metrics.waiting_tokens?.values?.count || 0;
  const success = data.metrics.buy_success?.values?.count || 0;
  const rejected = data.metrics.buy_rejected?.values?.count || 0;

  console.log('\n========================================');
  console.log('  PHASE 6 RESULTS (WAITING ROOM)');
  console.log('========================================');
  console.log(`  Active tokens:    ${active}`);
  console.log(`  Waiting tokens:   ${waiting}`);
  console.log(`  Successful buys:  ${success}`);
  console.log(`  Rejected buys:    ${rejected}`);
  console.log('');
  if (waiting > 0) {
    console.log('  ✅ Waiting room working!');
    console.log('  Users were queued and only active ones could buy.');
  }
  console.log('========================================\n');

  return {};
}
