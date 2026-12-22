import 'dotenv/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import { createApp, seedAdmin } from './app.js';
import { migrate } from './db.js';

const { DATABASE_URL, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD, PORT } = process.env;
if (!DATABASE_URL || !JWT_SECRET) throw new Error('Missing DATABASE_URL or JWT_SECRET');
const db = drizzle(DATABASE_URL);
const app = createApp(db, JWT_SECRET);
await migrate(db);
await seedAdmin(db, ADMIN_EMAIL, ADMIN_PASSWORD);
app.listen(Number(PORT || 4000), () => console.log('Krikbuzz API ready'));
