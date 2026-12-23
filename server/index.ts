import { gemini } from './ai.js';
import { bus } from './bus.js';
import { start } from "./start.js";
import { hub } from './hub.js';
import 'dotenv/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import { createApp, seedAdmin } from './app.js';
import { migrate } from './db.js';

const { DATABASE_URL, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD, PORT } = process.env;
if (!DATABASE_URL || !JWT_SECRET) throw new Error('Missing DATABASE_URL or JWT_SECRET');
const db = drizzle(DATABASE_URL);
const stream = hub(db);
const primary = process.env.ENABLE_SIMULATOR !== 'false';
if (primary) {
  await migrate(db);
  await seedAdmin(db, ADMIN_EMAIL, ADMIN_PASSWORD);
}
const shared = process.env.REDIS_URL ? await bus(process.env.REDIS_URL, stream) : undefined;
const app = createApp(db, JWT_SECRET, shared?.publish ?? stream.publish, gemini(shared?.reserve), shared?.limited);
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
start(app, stream, Number(PORT || 4000), primary);
