import assert from 'node:assert/strict';
import {bus} from '../server/bus.ts';
assert(process.env.TEST_REDIS_URL,'Use an empty isolated Redis database');
process.env.AI_RPD='10';
process.env.AI_RPM='5';
let watching=false;
const mock={watching:()=>watching,disconnect(){},publish(){}};
const a=await bus(process.env.TEST_REDIS_URL,mock), b=await bus(process.env.TEST_REDIS_URL,mock);
try {
  assert.equal(await a.reserve('summary'),false);
  watching=true;
  assert(await a.reserve('commentary'));
  assert(await b.reserve('summary'));
  assert.equal(await a.reserve('commentary'),false);
  const results=await Promise.all([a,b,a,b,a,b].map(x=>x.reserve('chat')));
  assert.equal(results.filter(Boolean).length,3);
  console.log('Shared budget, viewer check and concurrency passed');
} finally {a.close(); b.close()}
