import { features, type Event } from './features.js';
import { createAiService, type AiService, type Model } from './ai.js';
import express, { type RequestHandler, type ErrorRequestHandler } from 'express';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import jwt from 'jsonwebtoken';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { history, matches, since, simulator } from './live.js';
import type { Database, Store } from './db.js';

const derive: (password: string, salt: string, size: number) => Promise<Buffer> = promisify(scrypt);
const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(128)
});
const signup = credentials.extend({ name: z.string().trim().min(1).max(80) });

async function hash(password: string) {
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + (await derive(password, salt, 64)).toString('hex');
}

export async function seedAdmin(db: Database, email?: string, password?: string) {
  if (!email && !password) return;
  const admin = credentials.parse({ email, password });
  await db.execute(sql`
    INSERT INTO users(email,name,password_hash,role)
    VALUES (${admin.email},'Admin',${await hash(admin.password)},'admin')
    ON CONFLICT(email) DO NOTHING`);
  const { rows } = await db.execute(sql`SELECT role FROM users WHERE email=${admin.email}`);
  if (rows[0]?.role !== 'admin') throw new Error('Admin email already registered as fan');
}

export function createApp(db: Store, secret: string, publish: (event: Event) => void = () => {}, model: AiService | Model = createAiService(), sharedLimit?: (key:string,max:number)=>Promise<boolean>) {
  if (secret.length < 32) throw new Error('Set JWT_SECRET to at least 32 characters');
  const app = express();
  app.use(express.json({ limit: '16kb' }));
  app.use(express.static("dist/web"));
  app.get('/api/health', (_, res) => res.json({ status: 'ok' }));

  function session(user: Record<string, unknown>) {
    const token = jwt.sign({ sub: user.id, role: user.role }, secret, { expiresIn: '24h' });
    return { token, user };
  }

  app.post('/api/auth/signup', async (req, res) => {
    const input = signup.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Invalid name, email or password' });
    const { email, name, password } = input.data;
    const { rows } = await db.execute(sql`
      INSERT INTO users(email,name,password_hash) VALUES (${email},${name},${await hash(password)})
      ON CONFLICT(email) DO NOTHING RETURNING id,email,name,role`);
    if (!rows.length) return res.status(409).json({ error: 'Email already registered' });
    res.status(201).json(session(rows[0]));
  });

  app.post('/api/auth/login', async (req, res) => {
    const input = credentials.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Invalid input' });
    const { email, password } = input.data;
    const { rows } = await db.execute(sql`
      SELECT id,email,name,role,password_hash FROM users WHERE email=${email}`);
    const { password_hash, ...user } = rows[0] ?? {};
    const [salt, digest] = String(password_hash).split(':');
    const key = await derive(password, salt, 64);
    if (!digest || !timingSafeEqual(key, Buffer.from(digest, 'hex')))
      return res.status(401).json({ error: 'Invalid credentials' });
    res.json(session(user));
  });

  const requireUser = (admin = false): RequestHandler => (req, res, next) => {
    const token = req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
    try {
      const claims = jwt.verify(token ?? '', secret, { algorithms: ['HS256'] });
      if (typeof claims === 'string' || !claims.sub) throw new Error();
      if (admin && claims.role !== 'admin') return res.sendStatus(403);
      res.locals.userId = claims.sub;
    } catch {
      return res.sendStatus(401);
    }
    next();
  };
  const step = simulator(db, features(app, db, requireUser(), publish, model, sharedLimit));
  app.locals.step = step;
  app.get('/api/matches', async (_, res) => res.json({ matches: await matches(db) }));
  app.get('/api/matches/:id/balls', async (req, res) => {
    const after = since(req.query.since ?? '0');
    if (after < 0) return res.sendStatus(400);
    if (!(await matches(db)).some(m => m.id === req.params.id)) return res.sendStatus(404);
    res.json({ balls: await history(db, req.params.id, after) });
  });
  app.post('/api/matches/:id/simulate', requireUser(true), async (req, res) => {
    const ball = await step(String(req.params.id));
    if (!ball) return res.sendStatus(404);
    res.json(ball);
  });

  const handleError: ErrorRequestHandler = (err, _req, res, _next) => {
    res.status(err.status === 400 ? 400 : 500).json({ error: 'Request failed' });
  };
  app.use(handleError);
  return app;
}
