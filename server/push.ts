import { sql } from 'drizzle-orm';
import { sendNotification, setVapidDetails } from 'web-push';
import { z } from 'zod';
import type { Database } from './db.js';
import type { Ball } from './live.js';

export const subscriptionSchema = z.object({
  endpoint: z
    .string()
    .url()
    .max(1000)
    .refine(v => v.startsWith('https://'), 'Push endpoint must use HTTPS'),
  keys: z.object({
    p256dh: z.string().min(16).max(256),
    auth: z.string().min(8).max(128)
  })
});

export type PushSubscriptionInput = z.infer<typeof subscriptionSchema>;

export type PushSender = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string
) => Promise<unknown>;

let configuredKeyPair = '';

export function pushConfig() {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim() || '';
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim() || '';
  const subject = process.env.VAPID_SUBJECT?.trim() || 'mailto:noreply@example.org';
  const enabled = Boolean(publicKey && privateKey);
  if (enabled) {
    const pair = `${publicKey}:${privateKey}:${subject}`;
    if (configuredKeyPair !== pair) {
      setVapidDetails(subject, publicKey, privateKey);
      configuredKeyPair = pair;
    }
  }
  return { enabled, publicKey: enabled ? publicKey : null };
}

export async function savePushSubscription(db: Database, matchId: string, sub: PushSubscriptionInput) {
  await db.execute(sql`
    INSERT INTO push_subscriptions(endpoint, match_id, p256dh, auth)
    VALUES (${sub.endpoint}, ${matchId}, ${sub.keys.p256dh}, ${sub.keys.auth})
    ON CONFLICT (endpoint) DO UPDATE
    SET match_id=excluded.match_id, p256dh=excluded.p256dh, auth=excluded.auth
  `);
}

export async function removePushSubscription(db: Database, matchId: string, endpoint: string) {
  await db.execute(sql`
    DELETE FROM push_subscriptions WHERE endpoint=${endpoint} AND match_id=${matchId}
  `);
}

export function buildWicketPayload(ball: Ball) {
  const score = (ball.score ?? {}) as { runs?: number; wickets?: number; overs?: string };
  const runs = Number(score.runs ?? 0);
  const wickets = Number(score.wickets ?? 0);
  const overs = String(score.overs ?? `${Math.max(0, Number(ball.over) - 1)}.${ball.ballInOver}`);
  return JSON.stringify({
    title: `WICKET! ${ball.batter} out`,
    body: `${ball.bowler} bowls ${ball.batter} — ${runs}/${wickets} (${overs} ov)`,
    tag: `wicket-${ball.matchId}-${ball.seq}`,
    url: '/'
  });
}

export async function sendWicketPush(db: Database, ball: Ball, customSender?: PushSender) {
  if (!customSender && !pushConfig().enabled) return { sent: 0, removed: 0 };
  const { rows } = await db.execute(sql`
    SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE match_id=${String(ball.matchId)}
  `);
  if (!rows.length) return { sent: 0, removed: 0 };

  const payload = buildWicketPayload(ball);
  const sender: PushSender =
    customSender ??
    ((sub, body) => sendNotification(sub, body, { TTL: 60, urgency: 'high' }));

  const results = await Promise.allSettled(
    rows.map(row =>
      sender(
        {
          endpoint: String(row.endpoint),
          keys: { p256dh: String(row.p256dh), auth: String(row.auth) }
        },
        payload
      )
    )
  );

  let sent = 0;
  let removed = 0;
  let failed = 0;
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (r.status === 'fulfilled') {
      sent++;
      continue;
    }
    const statusCode = Number((r.reason as { statusCode?: number } | undefined)?.statusCode ?? 0);
    if (statusCode === 404 || statusCode === 410) {
      await db.execute(sql`DELETE FROM push_subscriptions WHERE endpoint=${String(rows[i].endpoint)}`);
      removed++;
    } else {
      failed++;
    }
  }
  if (failed > 0) console.warn(`[push] wicket delivery failed count=${failed} sent=${sent} removed=${removed}`);
  return { sent, removed };
}
