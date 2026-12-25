/**
 * Production-like AI + Realtime benchmark helper.
 * Usage:
 *   BASE_URL=https://34.100.216.46.sslip.io DELIVERIES=100 node scripts/bench-ai.mjs
 * Or run locally with an embedded PGlite instance (no BASE_URL) using synthetic doubles.
 * Reports client delivery latency separately from gateway and commentary timing,
 * queue observations, and fresh-model vs cached_model vs template coverage.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import WebSocket from 'ws';

const TARGET_DELIVERIES = Number(process.env.DELIVERIES || 100);
const CLIENT_COUNT = Number(process.env.CLIENTS || 50);

let base = process.env.BASE_URL;
let server, pg, appRef;
if (!base) {
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');
  const { migrate } = await import('../server/db.ts');
  const { createApp } = await import('../server/app.ts');
  const { createAiService, createMemoryBudget } = await import('../server/ai.ts');
  const { hub } = await import('../server/hub.ts');
  const { start } = await import('../server/start.ts');
  pg = new PGlite();
  const db = drizzle(pg);
  await migrate(db);
  const stream = hub(db);
  const mockProvider = {
    name: 'bench-double',
    model: 'qwen-double',
    configured: () => true,
    async generate(req) {
      await wait(req.task === 'commentary' ? 40 : 10);
      if (req.task === 'chat') return { outcome: 'success', text: 'SAFE', provider: 'bench-double', model: 'qwen-double', latencyMs: 10 };
      if (req.task === 'ask') return { outcome: 'success', text: 'top', provider: 'bench-double', model: 'qwen-double', latencyMs: 10 };
      if (req.task === 'summary') return { outcome: 'success', text: '0,1,2', provider: 'bench-double', model: 'qwen-double', latencyMs: 10 };
      return { outcome: 'success', text: 'Dot ball — solid defense.', provider: 'bench-double', model: 'qwen-double', latencyMs: 40 };
    }
  };
  const ai = createAiService({
    providers: { 'bench-double': mockProvider },
    routes: { commentary: ['bench-double'], chat: ['bench-double'], ask: ['bench-double'], summary: ['bench-double'] },
    budget: createMemoryBudget(() => true, { 'bench-double': { rpm: 1000, rpd: 100000, tpm: 1000000, tpd: 10000000 } }),
    maxAttemptsPerCall: 1
  });
  appRef = createApp(db, 'b'.repeat(32), stream.publish, ai);
  server = start(appRef, stream, 0, false);
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
}

const pct = (list, p) => {
  if (!list.length) return 0;
  const s = list.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
};

const ballCreated = new Map();
const ballLatencies = [];
const gatewayLatencies = [];
const commentaryLatencies = [];
const commentarySources = new Map();
const fans = [];
let failure;

try {
  const startMatch = (await (await fetch(base + '/api/matches')).json()).matches.find(m => m.id === 'demo');
  assert(startMatch, 'demo match missing');
  const startSeq = startMatch.seq;

  await Promise.all(
    Array.from({ length: CLIENT_COUNT }, () => {
      const ws = new WebSocket(base.replace(/^http/, 'ws') + '/ws?matchId=demo&since=' + startSeq);
      fans.push(ws);
      ws.on('error', e => { failure = e; });
      ws.on('message', raw => {
        const msg = JSON.parse(raw);
        const now = Date.now();
        if (msg.type === 'ball') {
          const created = Date.parse(msg.createdAt);
          if (!ballCreated.has(msg.seq)) ballCreated.set(msg.seq, created);
          ballLatencies.push(now - created);
          if (msg.gatewayAt) gatewayLatencies.push(msg.gatewayAt - created);
        } else if (msg.type === 'commentary') {
          const created = ballCreated.get(msg.seq);
          if (created) commentaryLatencies.push(now - created);
          const src = msg.commentarySource || 'unknown';
          commentarySources.set(src, (commentarySources.get(src) || 0) + 1);
        }
      });
      return once(ws, 'open');
    })
  );

  // Sign up one synthetic user for chat probes (skip if external auth disabled).
  const email = `bench-${Date.now()}@example.org`;
  const signup = await fetch(base + '/api/auth/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Bench Fan', email, password: 'bench-password-123' })
  });
  const token = signup.ok ? (await signup.json()).token : null;

  const chatLatencies = [];
  const askLatencies = [];
  if (appRef) {
    for (let i = 0; i < TARGET_DELIVERIES; i++) {
      await appRef.locals.step('demo');
      if (i % 25 === 0) {
        const t0 = Date.now();
        await fetch(base + '/api/matches/demo/ask', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ question: 'Who is the top scorer?' })
        });
        askLatencies.push(Date.now() - t0);
        if (token) {
          const c0 = Date.now();
          await fetch(base + '/api/matches/demo/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: JSON.stringify({ text: 'Great shot India!' })
          });
          chatLatencies.push(Date.now() - c0);
        }
      }
      await wait(60);
    }
    await wait(500);
  } else {
    const endAt = startSeq + TARGET_DELIVERIES;
    const deadline = Date.now() + TARGET_DELIVERIES * 4000;
    while (ballCreated.size < TARGET_DELIVERIES && Date.now() < deadline) {
      if (failure) throw failure;
      await wait(250);
    }
    console.log('Observed deliveries up to seq:', startSeq + ballCreated.size, 'target:', endAt);
  }

  console.log(
    JSON.stringify(
      {
        clients: CLIENT_COUNT,
        deliveriesObserved: ballCreated.size,
        liveBallLatencyMs: { p50: pct(ballLatencies, 0.5), p95: pct(ballLatencies, 0.95), max: Math.max(0, ...ballLatencies) },
        gatewayLatencyMs: { p50: pct(gatewayLatencies, 0.5), p95: pct(gatewayLatencies, 0.95), max: Math.max(0, ...gatewayLatencies) },
        commentaryLatencyMs: { p50: pct(commentaryLatencies, 0.5), p95: pct(commentaryLatencies, 0.95), max: Math.max(0, ...commentaryLatencies) },
        commentaryCoverage: Object.fromEntries(commentarySources),
        askLatencyMs: { p95: pct(askLatencies, 0.95), max: Math.max(0, ...askLatencies) },
        chatLatencyMs: { p95: pct(chatLatencies, 0.95), max: Math.max(0, ...chatLatencies) },
        internalMetrics: appRef?.locals.aiMetrics?.() ?? null
      },
      null,
      2
    )
  );
} finally {
  fans.forEach(ws => ws.terminate());
  server?.close();
  await pg?.close();
}
