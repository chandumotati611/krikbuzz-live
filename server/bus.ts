import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import type { Event } from './features.js';
import type { hub } from './hub.js';

const channel = 'krikbuzz:events';
const rateScript = `
  redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',ARGV[1]-10000)
  if redis.call('ZCARD',KEYS[1]) >= tonumber(ARGV[2]) then return 1 end
  redis.call('ZADD',KEYS[1],ARGV[1],ARGV[3])
  redis.call('PEXPIRE',KEYS[1],10000)
  return 0`;

// Atomic reservation across both nodes. Count failed provider requests too.
const reserve = `
  local now = tonumber(ARGV[1])
  local background = ARGV[3]=='commentary' or ARGV[3]=='summary'
  if background and ARGV[6]=='0' and redis.call('EXISTS',KEYS[2])==0 then return 0 end
  redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now-86400000)
  local count=redis.call('ZCARD',KEYS[1])
  local minute=redis.call('ZCOUNT',KEYS[1],now-60000,'+inf')
  if count>=tonumber(ARGV[4]) or minute>=tonumber(ARGV[5]) then return 0 end
  if background and (minute>=math.ceil(ARGV[5]/3) or
    redis.call('ZCOUNT',KEYS[3],now-86400000,'+inf')>=math.floor(ARGV[4]/5)) then return 0 end
  redis.call('ZADD',KEYS[1],now,ARGV[2])
  redis.call('PEXPIRE',KEYS[1],86400000)
  if background then
    redis.call('ZREMRANGEBYSCORE',KEYS[3],'-inf',now-86400000)
    redis.call('ZADD',KEYS[3],now,ARGV[2])
    redis.call('PEXPIRE',KEYS[3],86400000)
  end
  return 1`;

export async function bus(url: string, stream: ReturnType<typeof hub>) {
  const pub = new Redis(url, { maxRetriesPerRequest: 1 });
  const sub = pub.duplicate();
  const interrupt = () => stream.disconnect();
  sub.on('close', interrupt);
  sub.on('message', (_, json) => stream.publish(JSON.parse(json)));
  await sub.subscribe(channel);
  const presence = setInterval(()=>{
    if (stream.watching()) void pub.set('krikbuzz:viewer','1','EX',8).catch(()=>{});
  },3000);
  return {
    redis: pub,
    async reserve(task: string) {
      return await pub.eval(reserve,3,'krikbuzz:ai','krikbuzz:viewer','krikbuzz:background',
        Date.now(),randomUUID(),task,process.env.AI_RPD || '100',process.env.AI_RPM || '5',
        stream.watching()?'1':'0') === 1;
    },
    publish(event: Event) {
      void pub.publish(channel, JSON.stringify(event)).catch(interrupt);
    },
    async limited(key: string, max: number) {
      return await pub.eval(rateScript,1,'krikbuzz:'+key,Date.now(),max,randomUUID()) === 1;
    },
    close() { clearInterval(presence); sub.disconnect(); pub.disconnect(); }
  };
}
