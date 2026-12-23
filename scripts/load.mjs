import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import WebSocket from 'ws';
import assert from 'node:assert/strict';

let base = process.env.BASE_URL;
let server, pg, replica, alternate;
const buses = [];
if (!base) {
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');
  const { migrate } = await import('../server/db.ts');
  const { createApp } = await import('../server/app.ts');
  const { hub } = await import('../server/hub.ts');
  const { start } = await import('../server/start.ts');
  pg = new PGlite();
  const db = drizzle(pg);
  await migrate(db);
  const stream = hub(db);
  async function node(stream, primary) {
    const shared = process.env.TEST_REDIS_URL ?
      await (await import('../server/bus.ts')).bus(process.env.TEST_REDIS_URL, stream) : null;
    if (shared) buses.push(shared);
    return start(createApp(db, 't'.repeat(32), shared?.publish ?? stream.publish, undefined, shared?.limited), stream, 0, primary);
  }
  if (process.env.TEST_REDIS_URL) {
    replica = await node(hub(db), false);
    alternate = 'http://127.0.0.1:' + replica.address().port;
  }
  server = await node(stream, true);
  if (!server.listening) await once(server,'listening');
  base = 'http://127.0.0.1:' + server.address().port;
}
const read = async path => (await fetch(base + '/api/matches' + path)).json();
const {seq} = (await read('')).matches.find(m => m.id === 'demo');
const fans = Array.from({length:50}, (_,i) => ({last:seq,url:i%2 && alternate || base}));
let worst = 0;
function connect(fan, replayThrough = seq) {
  const ws = new WebSocket(fan.url.replace(/^http/,'ws') + '/ws?matchId=demo&since=' + fan.last);
  fan.ws = ws;
  ws.on('message', data => {
    const msg = JSON.parse(data);
    if (msg.type !== 'ball') return;
    assert.equal(msg.seq, fan.last+1);
    fan.last++;
    if (msg.seq > replayThrough) worst = Math.max(worst, Date.now()-Date.parse(msg.createdAt));
  });
  return once(ws,'open');
}
async function until(group, n) {
  const end = Date.now()+15000;
  while (group.some(f => f.last < n)) {
    assert(Date.now()<end, 'Missing delivery');
    await wait(20);
  }
}
try {
  await Promise.all(fans.map(f => connect(f)));
  await until(fans, seq+2);
  const offline = fans.slice(0,10);
  offline.forEach(f => f.ws.close());
  await until(fans.slice(10), seq+4);
  await Promise.all(offline.map(f => connect(f, seq+4)));
  await until(fans, seq+6);
  const {balls} = await read('/demo/balls?since='+seq);
  assert.deepEqual(balls.slice(0,6).map(b=>b.seq), Array.from({length:6},(_,i)=>seq+i+1));
  console.log('50 fans, 10 replays, max live latency', worst, 'ms');
  assert(worst<1000);
} finally {
  fans.forEach(f => f.ws?.terminate());
  server?.close();
  replica?.close();
  buses.forEach(b=>b.close());
  await pg?.close();
}
