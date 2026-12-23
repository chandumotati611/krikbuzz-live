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

export async function bus(url: string, stream: ReturnType<typeof hub>) {
  const pub = new Redis(url, { maxRetriesPerRequest: 1 });
  const sub = pub.duplicate();
  const interrupt = () => stream.disconnect();
  sub.on('close', interrupt);
  sub.on('message', (_, json) => stream.publish(JSON.parse(json)));
  await sub.subscribe(channel);
  return {
    publish(event: Event) {
      void pub.publish(channel, JSON.stringify(event)).catch(interrupt);
    },
    async limited(key: string, max: number) {
      return await pub.eval(rateScript,1,'krikbuzz:'+key,Date.now(),max,randomUUID()) === 1;
    },
    close() { sub.disconnect(); pub.disconnect(); }
  };
}
