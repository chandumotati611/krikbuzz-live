import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from './db.js';
import { createApp } from './app.js';
import type { Event } from './features.js';
import { points } from './predictions.js';
import { ROSTERS } from './cricket.js';

test('predict, settle, chat and grounded answers', async t => {
  const pg = new PGlite();
  t.after(()=>pg.close());
  const db = drizzle(pg);
  await migrate(db);
  const events: Event[] = [];
  const app = createApp(db,'t'.repeat(32),e=>events.push(e),async (task,prompt)=>
    task==='chat' ? prompt.includes('blocked example') ? 'BLOCK':'SAFE' : 'invented 999');
  const api = request(app);
  const {body} = await api.post('/api/auth/signup').send({name:'Fan',email:'a@example.org',password:'password'});
  const path = '/api/matches/demo/';
  const post = (route:string,data:object)=>api.post(path+route).set('Authorization','Bearer '+body.token).send(data);
  const predict = ()=>post('predictions',{innings:1,over:1,bucket:'0-5'});
  assert.deepEqual((await Promise.all([predict(),predict()])).map(r=>r.status).sort(),[201,409]);
  let runs = 0;
  for (let n=0;n<30;n++) {
    const ball = await app.locals.step('demo');
    if (!n) await predict().expect(409);
    runs += ball.runsExtra+ball.runsBatter;
    if (ball.score.legalBalls===6) break;
  }
  const board = (await api.get(path+'leaderboard').expect(200)).body.leaderboard;
  assert.equal(board[0].points, runs<=5 ? 10 : runs<=10 ? 3 : 0);
  assert.deepEqual([5,6,10,11].map(n=>points('11+',n)),[0,3,3,10]);
  await post('chat',{text:'blocked example'}).expect(422);
  for(let n=0;n<4;n++) await post('chat',{text:'Great ball'}).expect(201);
  await post('chat',{text:'Another'}).expect(429);
  assert.equal(events.filter(e=>e.type==='chat').length,4);
  assert(events.some(e=>e.type==='leaderboard'));
  const indiaPlayers = new RegExp(ROSTERS.India.join('|'));
  assert.match((await post('ask',{question:'Who is the top scorer?'})).body.answer, indiaPlayers);
  assert.match((await post('ask',{question:'Tomorrow’s weather?'})).body.answer,/can't answer/);
});

test('offline moderation and AI commentary cache', async () => {
  const { allowed, commentaryWorker } = await import('./ai.js');
  assert.equal(await allowed('f.u.c.k you',async ()=>'SAFE'),false);
  let calls = 0;
  const comment = commentaryWorker({execute:async()=>({rows:[]})},async()=>{
    calls++;
    return 'And that is a dot ball!';
  });
  const ball = {runsBatter:0, runsExtra:0, commentary:'Dot ball.', matchId:'demo', seq:1} as import('./live.js').Ball;
  assert.equal(await comment(ball),'And that is a dot ball!');
  await comment({...ball, seq:2});
  assert.equal(calls,1);
});
