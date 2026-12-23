import { summarize } from "./ai.js";
import { fresh, play, score } from "./cricket.js";
import { simulator, matches } from "./live.js";
import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { createApp, seedAdmin } from './app.js';
import { migrate } from './db.js';

test('health, login and server-enforced roles', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const db = drizzle(pg);
  await migrate(db);
  const api = request(createApp(db, 'x'.repeat(32)));
  const fan = { email: 'fan@example.org', password: 'test-only', name: 'Fan', role: 'admin' };
  await api.get('/api/health').expect(200, { status: 'ok' });
  const { body } = await api.post('/api/auth/signup').send(fan).expect(201);
  assert.equal(body.user.role, 'fan');
  await api.post('/api/auth/signup').send(fan).expect(409);
  await api.post('/api/auth/login').send({ ...fan, password: 'incorrect' }).expect(401);
  const simulate = () => api.post('/api/matches/demo/simulate');
  await simulate().expect(401);
  await simulate().set('Authorization', 'Bearer ' + body.token).expect(403);
  const admin = { ...fan, email: 'admin@example.org' };
  await seedAdmin(db, admin.email, admin.password);
  const login = await api.post('/api/auth/login').send(admin).expect(200);
  await simulate().set('Authorization', 'Bearer ' + login.body.token).expect(200);
  await pg.exec('UPDATE matches SET overs_per_innings=1');
  const step = simulator(db, () => {});
  for (let seq = 2; seq <= 50; seq++) {
    const ball = await step('demo');
    assert.equal(ball?.seq, seq);
    if (ball?.ended) {
      const recap = await summarize(db,ball,async () => "2,0,1");
      assert.equal(recap.highlights.length,3);
      assert.match(recap.highlights[0],/Boundaries/);
    }
    if (ball?.loop === 2) break;
  }
  assert.equal((await matches(db))[0].loop, 2);
});

test('extras and legal deliveries', () => {
  let state = fresh();
  for (const extra of ['wide','noball','bye','legbye',null,null,null,null] as const)
    state = play(state, { extra, bat: 0, wicket: false }).next;
  assert.deepEqual(score(state), { runs:4, wickets:0, legalBalls:6, overs:'1.0', runRate:4 });
});
