import { settle } from './predictions.js';
import { sql } from 'drizzle-orm';
import type { Database, Store } from './db.js';
import { fresh, play, playerName, score } from './cricket.js';

export function since(value: unknown) {
  return typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))
    ? Number(value) : -1;
}

export async function matches(db: Database) {
  const { rows } = await db.execute(sql`SELECT * FROM matches ORDER BY id`);
  return rows.map(row => ({
    id: String(row.id), teamA: String(row.team_a), teamB: String(row.team_b),
    seq: Number(row.next_seq)-1, loop: Number(row.current_loop), innings: Number(row.current_innings),
    recap: row.recap, target: row.target, oversPerInnings: Number(row.overs_per_innings), status: 'live',
    score: score((row.state as ReturnType<typeof fresh>) ?? fresh())
  }));
}

export async function history(db: Database, id: string, after: number, until = Number.MAX_SAFE_INTEGER) {
  const { rows } = await db.execute(sql`
    SELECT * FROM balls WHERE match_id=${id} AND seq>${after} AND seq<=${until} ORDER BY seq`);
  return rows.map(format);
}

function format(row: Record<string, unknown>) {
  return {
    type: 'ball', ended: false, matchId: row.match_id, seq: Number(row.seq), loop: row.loop_number,
    innings: row.innings, over: row.over_number, ballInOver: row.ball_in_over,
    isLegal: row.is_legal, runsBatter: row.runs_batter, runsExtra: row.runs_extra,
    extraType: row.extra_type, isWicket: row.is_wicket, wicketType: row.wicket_type,
    batter: row.batter, bowler: row.bowler, score: row.score, commentary: row.commentary,
    createdAt: row.created_at
  };
}
export type Ball = ReturnType<typeof format>;

export function simulator(db: Store, publish: (ball: Ball) => void) {
  // Keep broadcasts in commit order even when an admin steps during a timer tick.
  let tail = Promise.resolve();
  return (id: string) => {
    const result = tail.then(() => db.transaction(async tx => {
      const { rows: [m] } = await tx.execute(sql`SELECT * FROM matches WHERE id=${id} FOR UPDATE`);
      if (!m) return null;
      const state = (m.state as ReturnType<typeof fresh>) ?? fresh();
      const { next, legal, extras, bat, extra, wicket } = play(state);
      const over = Math.floor(state.legalBalls/6)+1;
      const innings = Number(m.current_innings);
      const [batting, fielding] = innings === 1 ? [m.team_a,m.team_b] : [m.team_b,m.team_a];
      const commentary = wicket ? 'Bowled!' : extra ? extra+' — '+(bat+extras)+' total runs.' :
        bat ? bat+(bat===1 ? ' run.' : ' runs.') : 'Dot ball.';
      const { rows: [row] } = await tx.execute(sql`
        INSERT INTO balls(match_id,seq,loop_number,innings,over_number,ball_in_over,is_legal,
          runs_batter,runs_extra,extra_type,is_wicket,wicket_type,batter,bowler,score,commentary)
        VALUES (${id},${m.next_seq},${m.current_loop},${innings},${over},${state.legalBalls%6+1},
          ${legal},${bat},${extras},${extra},${wicket},${wicket ? 'bowled' : null},
          ${playerName(String(batting), state.striker)},${playerName(String(fielding), 11-(over-1)%5)},${JSON.stringify(score(next))},${commentary})
        RETURNING *`);
      const ended = next.legalBalls >= Number(m.overs_per_innings)*6 || next.wickets >= 10 ||
        (innings === 2 && next.runs >= Number(m.target));
      if (legal && next.legalBalls % 6 === 0) await settle(tx, id, Number(m.current_loop), innings, over);
      await tx.execute(sql`UPDATE matches SET next_seq=next_seq+1,
        current_loop=current_loop+${Number(ended && innings === 2)},
        current_innings=${ended ? 3-innings : innings},
        target=${ended ? (innings === 1 ? next.runs+1 : null) : m.target},
        state=${JSON.stringify(ended ? fresh() : next)} WHERE id=${id}`);
      return { ...format(row), ended };
    })).then(ball => {
      if (ball) publish(ball);
      return ball;
    });
    tail = result.then(() => {}, () => {});
    return result;
  };
}
