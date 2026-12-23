import { randomBytes } from 'node:crypto';
import 'dotenv/config';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { createApp } from '../dist/app.js';
import { migrate } from '../dist/db.js';
import { hub } from '../dist/hub.js';
import { start } from '../dist/start.js';

if (process.env.DEMO_AI !== 'live') delete process.env.GEMINI_API_KEY;
const pg = new PGlite('.demo-db');
const db = drizzle(pg);
await migrate(db);
const stream = hub(db);
const app = createApp(db, randomBytes(32).toString('hex'), stream.publish);
const port = Number(process.env.DEMO_PORT || 4000);
const server = start(app, stream, port);
server.on('listening', () => console.log('Open http://localhost:' + port));

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  server.close();
  server.closeAllConnections?.();
  await pg.close().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
