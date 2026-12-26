import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import request from 'supertest';
import { createApp } from './app.js';
import { migrate } from './db.js';
import { buildWicketPayload, savePushSubscription, sendWicketPush } from './push.js';
import type { Ball } from './live.js';

function makeWicketBall(): Ball {
  return {
    type: 'ball',
    ended: false,
    matchId: 'demo',
    seq: 42,
    loop: 1,
    innings: 1,
    over: 5,
    ballInOver: 2,
    isLegal: true,
    runsBatter: 0,
    runsExtra: 0,
    extraType: null,
    isWicket: true,
    wicketType: 'bowled',
    batter: 'Travis Head',
    bowler: 'Jasprit Bumrah',
    score: { runs: 41, wickets: 2, legalBalls: 26, overs: '4.2', runRate: 9.46 },
    commentary: 'Bowled!',
    commentarySource: 'template',
    commentaryProvider: 'fallback',
    commentaryModel: 'template-v1',
    commentaryStatus: 'pending',
    commentaryGeneratedAt: null,
    createdAt: new Date().toISOString()
  };
}

test('push subscription API validates endpoints and cleans up stale 410 subscriptions', async t => {
  const prevPub = process.env.VAPID_PUBLIC_KEY;
  const prevPriv = process.env.VAPID_PRIVATE_KEY;
  const prevSub = process.env.VAPID_SUBJECT;
  process.env.VAPID_PUBLIC_KEY = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';
  process.env.VAPID_PRIVATE_KEY = 'UUxI4O8-FbRouAevSmBQ6o18hgE4nSG3qwvJTfKc-ls';
  process.env.VAPID_SUBJECT = 'mailto:test@example.org';
  t.after(() => {
    if (prevPub === undefined) delete process.env.VAPID_PUBLIC_KEY;
    else process.env.VAPID_PUBLIC_KEY = prevPub;
    if (prevPriv === undefined) delete process.env.VAPID_PRIVATE_KEY;
    else process.env.VAPID_PRIVATE_KEY = prevPriv;
    if (prevSub === undefined) delete process.env.VAPID_SUBJECT;
    else process.env.VAPID_SUBJECT = prevSub;
  });

  const pg = new PGlite();
  t.after(() => pg.close());
  const db = drizzle(pg);
  await migrate(db);
  const app = createApp(db, 's'.repeat(32));
  const api = request(app);

  // Public key endpoint reports enabled when VAPID keys exist.
  const keyRes = await api.get('/api/push/public-key').expect(200);
  assert.equal(keyRes.body.enabled, true);
  assert.equal(keyRes.body.publicKey, process.env.VAPID_PUBLIC_KEY);

  // Reject insecure http:// endpoints.
  await api
    .post('/api/matches/demo/push/subscribe')
    .send({ endpoint: 'http://example.org/push', keys: { p256dh: 'x'.repeat(24), auth: 'y'.repeat(16) } })
    .expect(400);

  // Accept valid https:// endpoint.
  const goodEndpoint = 'https://push.example.org/sub/1';
  await api
    .post('/api/matches/demo/push/subscribe')
    .send({ endpoint: goodEndpoint, keys: { p256dh: 'a'.repeat(32), auth: 'b'.repeat(16) } })
    .expect(201);

  // Add a stale endpoint that will return 410 Gone.
  const staleEndpoint = 'https://push.example.org/sub/stale';
  await savePushSubscription(db, 'demo', {
    endpoint: staleEndpoint,
    keys: { p256dh: 'c'.repeat(32), auth: 'd'.repeat(16) }
  });

  const delivered: string[] = [];
  const res = await sendWicketPush(db, makeWicketBall(), async (sub, payload) => {
    if (sub.endpoint === staleEndpoint) {
      const err = Object.assign(new Error('Gone'), { statusCode: 410 });
      throw err;
    }
    delivered.push(payload);
  });

  assert.equal(res.sent, 1);
  assert.equal(res.removed, 1);
  assert.equal(delivered.length, 1);
  const parsed = JSON.parse(delivered[0]);
  assert.match(parsed.title, /WICKET! Travis Head out/);
  assert.match(parsed.body, /Jasprit Bumrah bowls Travis Head — 41\/2 \(4\.2 ov\)/);

  // Stale subscription was deleted; live one remains.
  const { rows } = await db.execute(sql`SELECT endpoint FROM push_subscriptions`);
  assert.deepEqual(rows.map(r => r.endpoint), [goodEndpoint]);

  // Payload builder matches contract.
  assert.equal(JSON.parse(buildWicketPayload(makeWicketBall())).tag, 'wicket-demo-42');

  // Unsubscribe removes endpoint cleanly.
  await api.delete('/api/matches/demo/push/subscribe').send({ endpoint: goodEndpoint }).expect(200);
  const after = await db.execute(sql`SELECT count(*)::int AS n FROM push_subscriptions`);
  assert.equal(after.rows[0].n, 0);
});
