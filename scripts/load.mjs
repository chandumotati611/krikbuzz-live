import { monitorEventLoopDelay } from 'node:perf_hooks';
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
const latest = async () => (await read('')).matches.find(m=>m.id==='demo').seq;
const seq = await latest();
const fans = Array.from({length:50}, (_,i)=>({last:seq,url:i%2 && alternate || base}));
const live=[], setup=[], replay=[];
const delays=monitorEventLoopDelay({resolution:20}); delays.enable();
const stages=[], arrivals=new Map();
let failure;
function connect(fan){
  const started=Date.now();
  const ws=new WebSocket(fan.url.replace(/^http/,'ws')+'/ws?matchId=demo&since='+fan.last,{handshakeTimeout:15000});
  fan.ws=ws;
  let opened;
  ws.on('open',()=>{opened=Date.now();setup.push(opened-started)});
  ws.on('error',e=>{failure=e});
  ws.on('close',(code)=>{if(fan.ws===ws) failure=Error('Unexpected close '+code+' after '+fan.last)});
  ws.on('message',data=>{
    const msg=JSON.parse(data);
    if(msg.type!=='ball')return;
    assert.equal(msg.seq,fan.last+1);
    fan.last++;
    const created=Date.parse(msg.createdAt);
    assert(Number.isFinite(created));
    if(created<opened) replay.push(Date.now()-opened);
    else {
      const ms=Date.now()-created; live.push(ms);
      if(msg.gatewayAt) stages.push(msg.gatewayAt-created);
      const times=arrivals.get(msg.seq)??[];times.push(ms);arrivals.set(msg.seq,times);
    }
  });
  return once(ws,'open');
}
async function until(group,n){
  const end=Date.now()+15000;
  while(group.some(f=>f.last<n)){
    if(failure)throw failure;
    assert(Date.now()<end,'Missing delivery '+n+', slowest '+Math.min(...group.map(f=>f.last)));
    await wait(20);
  }
}
try{
  await Promise.all(fans.map(connect));
  const start=await latest();
  await until(fans,start+3);
  const offline=fans.slice(0,10);
  for(const f of offline){const ws=f.ws;f.ws=null;ws.close()}
  const cutoff=Math.max(...fans.map(f=>f.last));
  await until(fans.slice(10),cutoff+2);
  await Promise.all(offline.map(connect));
  const resumed=await latest();
  await until(fans,resumed+3);
  const {balls}=await read('/demo/balls?since='+seq);
  assert.deepEqual(balls.slice(0,resumed+3-seq).map(b=>b.seq),Array.from({length:resumed+3-seq},(_,i)=>seq+i+1));
  if(failure)throw failure;
  live.sort((a,b)=>a-b);
  console.log({clientLoopMaxMs:Math.round(delays.max/1e6),serverMaxMs:stages.length?Math.max(...stages):null,perBallMinMax:[...arrivals.values()].map(a=>[Math.min(...a),Math.max(...a)])});
  console.log({clients:50,reconnects:10,live:live.length,handshakeMaxMs:Math.max(...setup),
    replayMaxMs:Math.max(0,...replay),minMs:live[0],p95Ms:live[Math.floor(live.length*.95)],maxMs:live.at(-1)});
  assert(live.length>=300 && live[0]>=0,'Check clock sync and sample size');
  assert(live.at(-1)<1000,'Live delivery exceeded 1 second');
}finally{
  fans.forEach(f=>f.ws?.terminate());
  server?.close();replica?.close();buses.forEach(b=>b.close());await pg?.close();
}
