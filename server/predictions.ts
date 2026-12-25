import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database, Store } from './db.js';

const buckets = ['0-5','6-10','11+'] as const;
export const prediction = z.object({
  innings: z.number().int().min(1).max(2), over: z.number().int().positive(),
  bucket: z.enum(buckets)
});

export function predict(db: Store, id: string, user: string, p: z.infer<typeof prediction>) {
  return db.transaction(async tx => {
    const { rows: [m] } = await tx.execute(sql`SELECT * FROM matches WHERE id=${id} FOR UPDATE`);
    if (!m) return 404;
    const currentInnings = Number(m.current_innings);
    const oversPerInnings = Number(m.overs_per_innings);
    const state = (m.state ?? { legalBalls: 0 }) as { legalBalls?: number };
    const legalBalls = Number(state.legalBalls ?? 0);
    // An over is locked the moment ANY delivery (including wide/noball) is recorded for it.
    const { rows: [last] } = await tx.execute(sql`
      SELECT COALESCE(MAX(over_number), 0)::int AS max_over FROM balls
      WHERE match_id=${id} AND loop_number=${m.current_loop} AND innings=${currentInnings}`);
    const maxStartedOver = Number(last?.max_over ?? 0);
    const readyOver = Math.floor(legalBalls / 6) + 1;
    // Stay open for an over that is ready (not yet started) even if prior overs completed,
    // and move to the next over immediately once the first delivery (even a wide/noball) arrives.
    const upcoming = Math.max(readyOver, maxStartedOver + 1);
    const nextInnings = upcoming > oversPerInnings;
    if (nextInnings && currentInnings >= 2) return 409;
    const targetInnings = currentInnings + Number(nextInnings);
    const targetOver = nextInnings ? 1 : upcoming;
    if (p.innings !== targetInnings || p.over !== targetOver) return 409;
    const { rows } = await tx.execute(sql`
      INSERT INTO predictions(user_id,match_id,loop_number,innings,over_number,bucket)
      VALUES (${user},${id},${m.current_loop},${p.innings},${p.over},${p.bucket})
      ON CONFLICT DO NOTHING RETURNING bucket`);
    return rows.length ? 201 : 409;
  });
}

export function points(bucket: string, runs: number) {
  const distance = Math.abs(buckets.indexOf(bucket as typeof buckets[number]) - (runs<=5 ? 0 : runs<=10 ? 1 : 2));
  return [10,3,0][distance];
}

export async function settle(tx: Database, id: string, loop: number, innings: number, over: number) {
  const key = sql`match_id=${id} AND loop_number=${loop} AND innings=${innings} AND over_number=${over}`;
  const { rows: [total] } = await tx.execute(sql`SELECT sum(runs_extra+runs_batter) AS runs FROM balls WHERE ${key}`);
  for (const bucket of buckets) {
    await tx.execute(sql`UPDATE predictions SET points_awarded=${points(bucket, Number(total.runs))},
      scored_at=now() WHERE ${key} AND bucket=${bucket} AND scored_at IS NULL`);
  }
}

export async function leaderboard(db: Database, id: string, loop?: number) {
  const { rows } = await db.execute(sql`
    SELECT p.user_id AS "userId", u.name, sum(points_awarded)::int AS points,
      count(*) FILTER (WHERE points_awarded=10)::int AS "exactHits",
      count(*) FILTER (WHERE points_awarded=3)::int AS "closeHits"
    FROM predictions p JOIN users u ON p.user_id=u.id
    WHERE match_id=${id} AND loop_number=coalesce(${loop ?? null}::int,
      (SELECT current_loop FROM matches WHERE id=${id})) AND scored_at IS NOT NULL
    GROUP BY p.user_id,u.name ORDER BY points DESC,"exactHits" DESC,p.user_id`);
  return rows;
}
