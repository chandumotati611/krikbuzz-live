import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import type { Store } from './db.js';
import type { Ball } from './live.js';
import { aiServiceFromModel, createAiService, type AiService, type Model } from './ai.js';
import { leaderboard, predict, prediction } from './predictions.js';
import {
  pushConfig,
  removePushSubscription,
  savePushSubscription,
  sendWicketPush,
  subscriptionSchema
} from './push.js';

export type Event =
  | Ball
  | { type: 'summary' | 'chat' | 'leaderboard' | 'commentary'; matchId: string; [field: string]: unknown };

export function features(
  app: Express,
  db: Store,
  auth: RequestHandler,
  publish: (event: Event) => void,
  aiInput: AiService | Model = createAiService(),
  sharedLimit?: (key: string, max: number) => Promise<boolean>
) {
  const ai: AiService = typeof aiInput === 'function' ? aiServiceFromModel(aiInput) : aiInput;
  const path = '/api/matches/:id';
  const worker = ai.createWorker(db, update => {
    publish({ type: 'commentary', ...update });
  });
  app.locals.commentaryWorker = worker;
  app.locals.aiMetrics = () => ai.metrics.snapshot();

  const windows = new Map<string, number[]>();
  function limited(key: string, max: number) {
    if (sharedLimit) return sharedLimit(key, max);
    const now = Date.now();
    const recent = (windows.get(key) ?? []).filter(time => time > now - 10000);
    if (recent.length >= max) return true;
    windows.set(key, [...recent, now]);
    const entry = windows.get(key);
    setTimeout(() => {
      if (windows.get(key) === entry) windows.delete(key);
    }, 10000).unref();
    return false;
  }

  app.get('/api/push/public-key', (_req, res) => {
    res.json(pushConfig());
  });

  app.use(path, async (req, res, next) => {
    const { rows } = await db.execute(sql`SELECT id FROM matches WHERE id=${req.params.id}`);
    if (!rows.length) return res.sendStatus(404);
    next();
  });

  app.post(path + '/predictions', auth, async (req, res) => {
    const input = prediction.safeParse(req.body);
    if (!input.success) return res.sendStatus(400);
    const status = await predict(db, String(req.params.id), res.locals.userId, input.data);
    if (status !== 201) return res.sendStatus(status);
    res.status(201).json(input.data);
  });

  app.get(path + '/leaderboard', async (req, res) => {
    res.json({ leaderboard: await leaderboard(db, String(req.params.id)) });
  });

  app.get(path + '/chat', async (req, res) => {
    const { rows } = await db.execute(sql`
      SELECT c.id, u.name, c.text, c.created_at AS "createdAt"
      FROM chat_messages c JOIN users u ON u.id=c.user_id
      WHERE c.match_id=${req.params.id}
      ORDER BY c.id DESC LIMIT 50
    `);
    res.json({ messages: rows.reverse() });
  });

  app.post(path + '/chat', auth, async (req, res) => {
    const input = z.string().trim().min(1).max(400).safeParse(req.body?.text);
    if (!input.success) return res.sendStatus(400);
    const user = res.locals.userId;
    if (await limited('chat:' + user, 5)) return res.sendStatus(429);
    const decision = await ai.moderate(input.data);
    if (decision.allowed === null) return res.sendStatus(503);
    if (!decision.allowed) return res.status(422).json({ error: 'Message blocked' });
    const matchId = String(req.params.id);
    const {
      rows: [message]
    } = await db.execute(sql`
      INSERT INTO chat_messages(user_id, match_id, text)
      VALUES (${user}, ${matchId}, ${input.data})
      RETURNING id, text, created_at AS "createdAt", (SELECT name FROM users WHERE id=${user}) AS name
    `);
    const event = { ...message, type: 'chat' as const, matchId };
    publish(event);
    res.status(201).json(event);
  });

  app.post(path + '/push/subscribe', async (req, res) => {
    if (!pushConfig().enabled) return res.status(503).json({ error: 'Push notifications unavailable' });
    const input = subscriptionSchema.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Invalid push subscription' });
    if (await limited('push:' + req.ip, 10)) return res.sendStatus(429);
    await savePushSubscription(db, String(req.params.id), input.data);
    res.status(201).json({ subscribed: true });
  });

  app.delete(path + '/push/subscribe', async (req, res) => {
    const endpoint = z.string().url().max(1000).safeParse(req.body?.endpoint);
    if (!endpoint.success) return res.sendStatus(400);
    if (await limited('push:' + req.ip, 10)) return res.sendStatus(429);
    await removePushSubscription(db, String(req.params.id), endpoint.data);
    res.json({ subscribed: false });
  });

  app.post(path + '/ask', async (req, res) => {
    const input = z.string().trim().min(1).max(300).safeParse(req.body?.question);
    if (!input.success) return res.sendStatus(400);
    if (await limited('ask:' + req.ip, 10)) return res.sendStatus(429);
    res.json({ answer: await ai.ask(db, String(req.params.id), input.data) });
  });

  return (ball: Ball) => {
    publish(ball);
    const matchId = String(ball.matchId);
    if (ball.isLegal && ball.ballInOver === 6) {
      void leaderboard(db, matchId, Number(ball.loop))
        .then(rows => publish({ type: 'leaderboard', matchId, loop: ball.loop, leaderboard: rows }))
        .catch(console.error);
    }
    if (ball.isWicket) {
      void sendWicketPush(db, ball).catch(() => {});
    }
    if (ball.ended) {
      void ai
        .summarize(db, ball)
        .then(recap => publish({ type: 'summary', matchId, recap }))
        .catch(console.error);
    }
    worker.wake();
  };
}
