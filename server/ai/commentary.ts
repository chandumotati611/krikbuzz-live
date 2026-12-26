import { sql } from 'drizzle-orm';
import type { Database } from '../db.js';
import type { Ball } from '../live.js';
import type { AiMetrics } from './metrics.js';
import type { AiRouter } from './router.js';
import type { CommentarySource, CommentaryStatus } from './types.js';

export type CommentaryUpdate = {
  matchId: string;
  seq: number;
  commentary: string;
  commentarySource: CommentarySource;
  commentaryProvider: string;
  commentaryModel: string;
  commentaryStatus: CommentaryStatus;
  commentaryGeneratedAt: string;
};

const BANNED_SPECULATION =
  /\b(cover drive|square cut|pull shot|hook shot|sweep shot|mid[- ]?wicket|mid[- ]?off|mid[- ]?on|long[- ]?on|long[- ]?off|fine leg|third man|deep extra|slip|leg side|off side|crowd|stadium|roars|erupts|record|century|fifty|hat[- ]?trick|world cup|series|tournament|injury|weather|form|career|unbelievable|historic|legendary|captain|coach|umpire|victory|leg before|only batter|only bowler|yorker|bouncer|short[- ]?pitched|brilliant|dropped|drops it)\b/i;

const REQUIRED_OUTCOME_PATTERNS: Record<string, RegExp> = {
  wicket: /\b(wicket|bowled|out|stumps|dismissed)\b/i,
  wide: /\bwide\b/i,
  noball: /\bno[- ]?ball\b/i,
  bye: /\b(?<!leg[- ])byes?\b/i,
  legbye: /\bleg[- ]?byes?\b/i,
  '0': /\b(dot|no run|zero|0 runs?)\b/i,
  '1': /\b(single|singles(?!\s+out)|one|1 run)\b/i,
  '2': /\b(two|2 runs|brace|couple)\b/i,
  '3': /\b(three|3 runs)\b/i,
  '4': /\b(four|4 runs|boundary)\b/i,
  '6': /\b(six|6 runs|maximum)\b/i
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function outcomeKey(ball: Ball): string {
  if (ball.isWicket) return 'wicket';
  if (ball.extraType) return String(ball.extraType);
  return String(ball.runsBatter);
}

function pickVariant(ball: Ball, variants: string[]): string {
  const idx = Math.abs(Number(ball.seq) || 0) % variants.length;
  return variants[idx];
}

export function templateCommentary(ball: Ball): string {
  if (ball.isWicket) {
    return pickVariant(ball, [
      `${ball.bowler} bowls ${ball.batter}! Wicket.`,
      `Wicket! ${ball.bowler} gets the breakthrough — ${ball.batter} is bowled!`,
      `${ball.bowler} bowls ${ball.batter}! Stumps rattled, wicket!`
    ]);
  }
  if (ball.extraType === 'wide') {
    const total = Number(ball.runsBatter) + Number(ball.runsExtra);
    return `Wide ball from ${ball.bowler} — ${total} extra ${total === 1 ? 'run' : 'runs'}.`;
  }
  if (ball.extraType === 'noball') {
    const total = Number(ball.runsBatter) + Number(ball.runsExtra);
    return `No ball from ${ball.bowler} — ${total} ${total === 1 ? 'run' : 'runs'} added.`;
  }
  if (ball.extraType === 'bye') {
    const total = Number(ball.runsBatter) + Number(ball.runsExtra);
    return `Bye — ${total} ${total === 1 ? 'run' : 'runs'} off ${ball.bowler}.`;
  }
  if (ball.extraType === 'legbye') {
    const total = Number(ball.runsBatter) + Number(ball.runsExtra);
    return `Leg bye — ${total} ${total === 1 ? 'run' : 'runs'} off ${ball.bowler}.`;
  }
  const bat = Number(ball.runsBatter);
  if (bat === 0) {
    return pickVariant(ball, [
      `Dot ball — ${ball.bowler} to ${ball.batter}.`,
      `Dot ball — ${ball.bowler} keeps ${ball.batter} quiet.`,
      `No run — tight dot ball from ${ball.bowler} to ${ball.batter}.`,
      `Dot ball! ${ball.bowler} builds pressure on ${ball.batter}.`
    ]);
  }
  if (bat === 1) {
    return pickVariant(ball, [
      `Single taken by ${ball.batter} off ${ball.bowler}.`,
      `One run — ${ball.batter} keeps it moving off ${ball.bowler}.`,
      `Single! ${ball.batter} rotates strike off ${ball.bowler}.`
    ]);
  }
  if (bat === 4) {
    return pickVariant(ball, [
      `Four! ${ball.batter} finds the rope off ${ball.bowler}!`,
      `Boundary! ${ball.batter} sends it racing to the rope for four off ${ball.bowler}.`,
      `Four runs! Cleanly dispatched by ${ball.batter} off ${ball.bowler}.`,
      `Four runs! ${ball.batter} powers ${ball.bowler} to the boundary.`
    ]);
  }
  if (bat === 6) {
    return pickVariant(ball, [
      `Six! ${ball.batter} sends it over the rope off ${ball.bowler}!`,
      `Maximum! ${ball.batter} clears the rope off ${ball.bowler}!`,
      `Over the rope for six! ${ball.batter} launches ${ball.bowler}.`,
      `Six runs! Dispatched over the rope by ${ball.batter} off ${ball.bowler}.`
    ]);
  }
  return `${bat} runs for ${ball.batter} off ${ball.bowler}.`;
}

/**
 * Practical grounding validator:
 * - Single clean line, <= 140 chars
 * - Must name the actual ball outcome
 * - No speculative shot directions, crowd reactions, or historical claims
 * - Every integer emitted must exist in the supplied factual ball payload
 */
export function validateCommentaryLine(text: string, ball: Ball): boolean {
  const clean = text.trim();
  if (!clean || clean.length > 140 || /[\r\n]/.test(clean)) return false;
  const key = outcomeKey(ball);
  const pattern = REQUIRED_OUTCOME_PATTERNS[key];
  if (pattern && !pattern.test(clean)) return false;
  if (BANNED_SPECULATION.test(clean)) return false;

  // Reject contradicting outcomes so lines like "Legbye by wicket" or "bowled Rohit for 4 runs" fail.
  const isWicket = Boolean(ball.isWicket);
  const extra = ball.extraType ? String(ball.extraType) : null;
  const runsBatter = Number(ball.runsBatter);
  if (!isWicket) {
    if (/\b(wicket|wickets|dismissed|stumps|caught|lbw|stumped|run out|got out|is out|was out|out for|duck|falling|fell)\b/i.test(clean)) return false;
    if (/\bbowled\s+(him|her|them)\b/i.test(clean)) return false;
    const batterTokens = String(ball.batter).trim().split(/\s+/).filter(t => t.length >= 2);
    for (const token of batterTokens) {
      if (new RegExp(`\\b(bowled|bowls)\\s+${escapeRegExp(token)}\\b`, 'i').test(clean)) return false;
    }
    if (!extra && /\bbowled\b/i.test(clean)) return false;
  } else if (ball.wicketType === 'bowled' && /\b(caught|lbw|stumped|run out)\b/i.test(clean)) {
    return false;
  }
  if (extra !== 'wide' && /\bwide\b/i.test(clean)) return false;
  if (extra !== 'noball' && /\bno[- ]?ball\b/i.test(clean)) return false;
  if (extra !== 'legbye' && /\bleg[- ]?byes?\b/i.test(clean)) return false;
  if (extra !== 'bye' && /\b(?<!leg[- ])byes?\b/i.test(clean)) return false;
  if ((isWicket || extra || runsBatter !== 0) && /\bdot\b/i.test(clean)) return false;
  if (!isWicket && !extra && runsBatter === 0 && /\b(single|four|six|boundary|maximum)\b/i.test(clean)) return false;
  if (runsBatter !== 4 && runsBatter !== 6 && /\b(boundary|rope)\b/i.test(clean)) return false;
  if (runsBatter !== 4 && /\b(four|4 runs)\b/i.test(clean)) return false;
  if (runsBatter !== 6 && /\b(six|6 runs|maximum)\b/i.test(clean)) return false;

  const overStr = `${Number(ball.over) - 1}.${ball.ballInOver}`;
  const decimals = clean.match(/\d+\.\d+/g) ?? [];
  for (const dec of decimals) {
    if (dec !== overStr) return false;
  }

  const score = (ball.score ?? {}) as { runs?: number; wickets?: number; overs?: string };
  if (
    /\b(ending innings|ends the innings|final ball of the innings)\b/i.test(clean) &&
    Number(score.wickets ?? 0) < 10 &&
    Number(ball.over) < 20
  ) {
    return false;
  }
  const allowedNumbers = new Set<string>([
    String(ball.runsBatter),
    String(ball.runsExtra),
    String(Number(ball.runsBatter) + Number(ball.runsExtra)),
    String(ball.over),
    String(Number(ball.over) - 1),
    String(ball.ballInOver),
    String(score.runs ?? 0),
    String(score.wickets ?? 0)
  ]);
  const emittedNumbers = clean.match(/\d+/g) ?? [];
  for (const num of emittedNumbers) {
    if (!allowedNumbers.has(num)) return false;
  }

  // Reject ungrounded multi-letter proper names outside batter/bowler tokens and sentence starts.
  const allowedNames = new Set(
    `${ball.batter} ${ball.bowler} wide no ball bye leg legbye dot single two three four six wicket bowled runs run`
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
  );
  const words = clean.split(/\s+/);
  for (let i = 1; i < words.length; i++) {
    const raw = words[i].replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
    if (raw.length >= 2 && /^[A-Z][a-z]+$/.test(raw) && !allowedNames.has(raw.toLowerCase())) {
      const prev = words[i - 1];
      if (!/[.!?—-]$/.test(prev)) return false;
    }
  }
  return true;
}

function buildCommentaryPrompt(ball: Ball): { system: string; prompt: string } {
  const bat = Number(ball.runsBatter);
  const total = bat + Number(ball.runsExtra);
  let fact: string;
  if (ball.isWicket) {
    fact = pickVariant(ball, [
      `Wicket! ${ball.bowler} bowls ${ball.batter}, out.`,
      `Wicket! ${ball.bowler} rattles the stumps and bowls ${ball.batter}.`
    ]);
  } else if (ball.extraType === 'wide') {
    fact = `Wide ball by ${ball.bowler} to ${ball.batter}. ${total} extra ${total === 1 ? 'run' : 'runs'}.`;
  } else if (ball.extraType === 'noball') {
    fact = `No ball by ${ball.bowler} to ${ball.batter}. ${total} extra ${total === 1 ? 'run' : 'runs'}${bat ? ` (${bat} bat)` : ''}.`;
  } else if (ball.extraType === 'bye') {
    fact = `Bye. ${total} extra ${total === 1 ? 'run' : 'runs'} off ${ball.bowler} with ${ball.batter} batting.`;
  } else if (ball.extraType === 'legbye') {
    fact = `Leg bye. ${total} extra ${total === 1 ? 'run' : 'runs'} off ${ball.bowler} with ${ball.batter} batting.`;
  } else if (bat === 0) {
    fact = pickVariant(ball, [
      `Tight dot ball by ${ball.bowler} to ${ball.batter}. 0 runs.`,
      `Dot ball by ${ball.bowler}, keeps ${ball.batter} quiet. 0 runs.`
    ]);
  } else if (bat === 1) {
    fact = `${ball.batter} takes a single (1 run) off ${ball.bowler}.`;
  } else if (bat === 4) {
    fact = pickVariant(ball, [
      `Four runs! ${ball.batter} finds the rope off ${ball.bowler}.`,
      `Boundary for four! ${ball.batter} hits 4 runs off ${ball.bowler}.`
    ]);
  } else if (bat === 6) {
    fact = pickVariant(ball, [
      `Six runs! ${ball.batter} sends it over the rope off ${ball.bowler}.`,
      `Maximum, six runs! ${ball.batter} clears the rope off ${ball.bowler}.`
    ]);
  } else {
    fact = `${ball.batter} scores ${bat} runs off ${ball.bowler}.`;
  }
  return {
    system:
      'Rewrite as one crisp cricket commentary sentence (max 11 words). Keep exact bowler, batter, and outcome only.',
    prompt: fact
  };
}

export async function generateBallCommentary(
  ball: Ball,
  router: AiRouter,
  deadlineMs: number,
  maxOutputTokens = 22
): Promise<{
  commentary: string;
  source: CommentarySource;
  provider: string;
  model: string;
  status: CommentaryStatus;
}> {
  const { system, prompt } = buildCommentaryPrompt(ball);
  const res = await router.run(
    {
      task: 'commentary',
      system,
      prompt,
      maxOutputTokens,
      deadlineMs,
      temperature: 0.2
    },
    candidate => validateCommentaryLine(candidate.text, ball)
  );
  if (res.outcome === 'success' && res.text && validateCommentaryLine(res.text, ball)) {
    return {
      commentary: res.text.trim(),
      source: 'model',
      provider: res.provider,
      model: res.model,
      status: 'done'
    };
  }
  return {
    commentary: templateCommentary(ball),
    source: 'template',
    provider: 'fallback',
    model: 'template-v1',
    status: 'fallback'
  };
}

function rowToBall(row: Record<string, unknown>): Ball {
  return {
    type: 'ball',
    ended: false,
    matchId: row.match_id,
    seq: Number(row.seq),
    loop: Number(row.loop_number),
    innings: Number(row.innings),
    over: Number(row.over_number),
    ballInOver: Number(row.ball_in_over),
    isLegal: Boolean(row.is_legal),
    runsBatter: Number(row.runs_batter),
    runsExtra: Number(row.runs_extra),
    extraType: row.extra_type,
    isWicket: Boolean(row.is_wicket),
    wicketType: row.wicket_type,
    batter: String(row.batter),
    bowler: String(row.bowler),
    score: row.score,
    commentary: String(row.commentary ?? ''),
    commentarySource: (row.commentary_source as CommentarySource) ?? 'template',
    commentaryProvider: String(row.commentary_provider ?? 'fallback'),
    commentaryModel: String(row.commentary_model ?? 'template-v1'),
    commentaryStatus: (row.commentary_status as CommentaryStatus) ?? 'pending',
    commentaryGeneratedAt: row.commentary_generated_at ?? null,
    createdAt: row.created_at
  };
}

export async function enqueueCommentaryJob(tx: Database, matchId: string, seq: number) {
  await tx.execute(sql`
    INSERT INTO commentary_jobs(match_id, seq, status)
    VALUES (${matchId}, ${seq}, 'pending')
    ON CONFLICT (match_id, seq) DO NOTHING
  `);
}

export type CommentaryWorkerOptions = {
  db: Database;
  router: AiRouter;
  metrics: AiMetrics;
  publish: (update: CommentaryUpdate) => void;
  deadlineMs?: number;
  maxQueue?: number;
  pollMs?: number;
  staleLockMs?: number;
  maxOutputTokens?: number;
};

/**
 * Durable bounded worker backed by Postgres `commentary_jobs`.
 * - Single-slot processing by default (no unbounded fan-out)
 * - Uses FOR UPDATE SKIP LOCKED so multiple workers never duplicate a job
 * - Recovers stale `processing` locks after restarts
 * - Expires old/excess backlog instead of doing catch-up inference storms
 */
export function createCommentaryWorker(opts: CommentaryWorkerOptions) {
  const deadlineMs = opts.deadlineMs ?? Number(process.env.COMMENTARY_DEADLINE_MS || 10000);
  const maxQueue = opts.maxQueue ?? Number(process.env.COMMENTARY_MAX_QUEUE || 20);
  const pollMs = opts.pollMs ?? 400;
  const staleLockMs = opts.staleLockMs ?? 30_000;
  const maxOutputTokens = opts.maxOutputTokens ?? 22;
  let running = false;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  async function persistOutcome(
    matchId: string,
    seq: number,
    payload: {
      commentary: string;
      source: CommentarySource;
      provider: string;
      model: string;
      status: CommentaryStatus;
    }
  ): Promise<CommentaryUpdate> {
    const nowIso = new Date().toISOString();
    await opts.db.execute(sql`
      UPDATE balls SET
        commentary=${payload.commentary},
        commentary_source=${payload.source},
        commentary_provider=${payload.provider},
        commentary_model=${payload.model},
        commentary_status=${payload.status},
        commentary_generated_at=${nowIso}
      WHERE match_id=${matchId} AND seq=${seq}
    `);
    await opts.db.execute(sql`
      UPDATE commentary_jobs SET
        status=${payload.status},
        locked_at=NULL,
        updated_at=now()
      WHERE match_id=${matchId} AND seq=${seq}
    `);
    return {
      matchId,
      seq,
      commentary: payload.commentary,
      commentarySource: payload.source,
      commentaryProvider: payload.provider,
      commentaryModel: payload.model,
      commentaryStatus: payload.status,
      commentaryGeneratedAt: nowIso
    };
  }

  async function recoverAndExpire() {
    const staleSeconds = Math.max(5, Math.floor(staleLockMs / 1000));
    await opts.db.execute(sql`
      UPDATE commentary_jobs
      SET status='pending', locked_at=NULL, updated_at=now()
      WHERE status='processing'
        AND locked_at < now() - (${staleSeconds} * interval '1 second')
    `);

    const expireSeconds = Math.max(5, Math.ceil((deadlineMs * 3) / 1000));
    const { rows: expired } = await opts.db.execute(sql`
      UPDATE commentary_jobs
      SET status='expired', locked_at=NULL, last_error='deadline_expired', updated_at=now()
      WHERE status='pending'
        AND created_at < now() - (${expireSeconds} * interval '1 second')
      RETURNING match_id, seq
    `);
    for (const row of expired) {
      const { rows: updated } = await opts.db.execute(sql`
        UPDATE balls
        SET commentary_source=coalesce(commentary_source, 'template'),
            commentary_provider=coalesce(commentary_provider, 'fallback'),
            commentary_model=coalesce(commentary_model, 'template-v1'),
            commentary_status='expired'
        WHERE match_id=${row.match_id} AND seq=${row.seq}
          AND commentary_status IS DISTINCT FROM 'done'
        RETURNING *
      `);
      if (updated[0]) {
        const b = rowToBall(updated[0]);
        const line = templateCommentary(b);
        await opts.db.execute(sql`
          UPDATE balls SET commentary=${line}
          WHERE match_id=${b.matchId} AND seq=${b.seq} AND commentary_status='expired'
        `);
        opts.publish({
          matchId: String(b.matchId),
          seq: Number(b.seq),
          commentary: line,
          commentarySource: 'template',
          commentaryProvider: 'fallback',
          commentaryModel: 'template-v1',
          commentaryStatus: 'expired',
          commentaryGeneratedAt: new Date().toISOString()
        });
      }
    }

    // Bound pending backlog: expire oldest excess jobs so only newest deliveries stay queued.
    const { rows: overflow } = await opts.db.execute(sql`
      WITH ranked AS (
        SELECT match_id, seq, row_number() OVER (ORDER BY seq DESC) AS rn
        FROM commentary_jobs WHERE status='pending'
      )
      UPDATE commentary_jobs j
      SET status='expired', locked_at=NULL, last_error='queue_overflow', updated_at=now()
      FROM ranked r
      WHERE j.match_id=r.match_id AND j.seq=r.seq AND r.rn > ${maxQueue}
      RETURNING j.match_id, j.seq
    `);
    for (const row of overflow) {
      const { rows: updated } = await opts.db.execute(sql`
        UPDATE balls
        SET commentary_source=coalesce(commentary_source, 'template'),
            commentary_provider=coalesce(commentary_provider, 'fallback'),
            commentary_model=coalesce(commentary_model, 'template-v1'),
            commentary_status='expired'
        WHERE match_id=${row.match_id} AND seq=${row.seq}
          AND commentary_status IS DISTINCT FROM 'done'
        RETURNING *
      `);
      if (updated[0]) {
        const b = rowToBall(updated[0]);
        const line = templateCommentary(b);
        await opts.db.execute(sql`
          UPDATE balls SET commentary=${line}
          WHERE match_id=${b.matchId} AND seq=${b.seq} AND commentary_status='expired'
        `);
        opts.publish({
          matchId: String(b.matchId),
          seq: Number(b.seq),
          commentary: line,
          commentarySource: 'template',
          commentaryProvider: 'fallback',
          commentaryModel: 'template-v1',
          commentaryStatus: 'expired',
          commentaryGeneratedAt: new Date().toISOString()
        });
      }
    }

    const { rows: countRows } = await opts.db.execute(sql`
      SELECT count(*)::int AS n FROM commentary_jobs WHERE status IN ('pending','processing')
    `);
    opts.metrics.setQueueDepth(Number(countRows[0]?.n ?? 0));
  }

  async function claimOne(): Promise<Ball | null> {
    const { rows } = await opts.db.execute(sql`
      WITH next_job AS (
        SELECT match_id, seq FROM commentary_jobs
        WHERE status='pending' AND available_at <= now()
        ORDER BY seq DESC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      ),
      claimed AS (
        UPDATE commentary_jobs j
        SET status='processing', attempts=j.attempts+1, locked_at=now(), updated_at=now()
        FROM next_job n
        WHERE j.match_id=n.match_id AND j.seq=n.seq
        RETURNING j.match_id, j.seq
      )
      SELECT b.* FROM balls b JOIN claimed c ON b.match_id=c.match_id AND b.seq=c.seq
    `);
    if (!rows.length) return null;
    return rowToBall(rows[0]);
  }

  async function processOnce(): Promise<CommentaryUpdate | null> {
    await recoverAndExpire();
    const ball = await claimOne();
    if (!ball) return null;
    const outcome = await generateBallCommentary(ball, opts.router, deadlineMs, maxOutputTokens);
    const update = await persistOutcome(String(ball.matchId), Number(ball.seq), outcome);
    opts.publish(update);
    return update;
  }

  async function drain() {
    if (running || stopped) return;
    running = true;
    try {
      while (!stopped) {
        const result = await processOnce();
        if (!result) break;
      }
    } catch (err) {
      console.warn('[commentary-worker] error:', err instanceof Error ? err.message : 'unknown');
    } finally {
      running = false;
    }
  }

  return {
    wake() {
      void drain();
    },
    processOnce,
    start() {
      if (timer) return;
      stopped = false;
      void drain();
      timer = setInterval(() => void drain(), pollMs);
      timer.unref?.();
    },
    stop() {
      stopped = true;
      if (timer) {
        clearInterval(timer);
        timer = undefined;
      }
    }
  };
}
