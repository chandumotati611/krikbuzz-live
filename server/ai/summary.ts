import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../db.js';
import type { Ball } from '../live.js';
import type { AiRouter } from './router.js';
import type { SummaryRecap } from './types.js';

const SUMMARY_SYSTEM_PROMPT = [
  'You write exactly 3 crisp, engaging, factual cricket innings highlights (1 sentence each, max 24 words per highlight).',
  'Use ONLY the JSON stats provided — never invent shot types, crowd reactions, venues, records, partnerships, or any numbers/names not in the JSON.',
  'Reply ONLY with valid JSON matching: {"highlights":["...","...","..."]}.'
].join('\n');

const ProseHighlightsSchema = z.object({
  highlights: z.array(z.string().min(10).max(180)).length(3)
});

const BANNED_SUMMARY_TERMS =
  /\b(cover drive|square cut|pull shot|hook shot|sweep shot|crowd|stadium|roars|erupts|record|historic|legendary|world cup|series|tournament|injury|weather|career|umpire|coach|captain|victory|won the match|chased down|defended)\b/i;

function fmtOvers(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

function collectAllowedNumbers(values: Array<number | string>): Set<string> {
  const out = new Set<string>();
  for (const val of values) {
    const matches = String(val).match(/\d+/g);
    if (matches) {
      for (const m of matches) out.add(m);
    }
  }
  return out;
}

function validateHighlightLine(line: string, allowedNumbers: Set<string>, allowedNames: Set<string>): boolean {
  const clean = line.trim();
  if (!clean || clean.length > 180 || /[\r\n]/.test(clean)) return false;
  if (BANNED_SUMMARY_TERMS.test(clean)) return false;
  const nums = clean.match(/\d+/g) ?? [];
  for (const n of nums) {
    if (!allowedNumbers.has(n)) return false;
  }
  const words = clean.split(/\s+/);
  for (let i = 1; i < words.length; i++) {
    const raw = words[i].replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
    if (raw.length >= 2 && /^[A-Z][a-z]+$/.test(raw) && !allowedNames.has(raw.toLowerCase())) {
      const prev = words[i - 1];
      if (!/[.!?—:-]$/.test(prev)) return false;
    }
  }
  return true;
}

function parseLegacyIndices(text: string): number[] | null {
  const ids = text.replace(/\s/g, '').split(',');
  if (ids.length === 3 && new Set(ids).size === 3 && ids.every(x => /^[0-3]$/.test(x))) {
    return ids.map(Number);
  }
  return null;
}

function parseProseHighlights(text: string, allowedNumbers: Set<string>, allowedNames: Set<string>): string[] | null {
  const fenced = text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '');
  let raw: unknown;
  try {
    raw = JSON.parse(fenced);
  } catch {
    return null;
  }
  const parsed = ProseHighlightsSchema.safeParse(raw);
  if (!parsed.success) return null;
  const cleaned = parsed.data.highlights.map(s => s.trim());
  if (new Set(cleaned.map(s => s.toLowerCase())).size !== 3) return null;
  if (!cleaned.every(line => validateHighlightLine(line, allowedNumbers, allowedNames))) return null;
  return cleaned;
}

export async function summarizeInnings(
  db: Database,
  ball: Ball,
  router: AiRouter
): Promise<SummaryRecap> {
  const { rows } = await db.execute(sql`
    SELECT batter, bowler, over_number, runs_batter, runs_extra, extra_type, is_legal, is_wicket
    FROM balls
    WHERE match_id=${ball.matchId} AND loop_number=${ball.loop} AND innings=${ball.innings}
    ORDER BY seq
  `);
  const { rows: matchRows } = await db.execute(sql`
    SELECT team_a, team_b FROM matches WHERE id=${ball.matchId}
  `);
  const teamA = matchRows[0]?.team_a ? String(matchRows[0].team_a) : '';
  const teamB = matchRows[0]?.team_b ? String(matchRows[0].team_b) : '';
  const teamTokens = `${teamA} ${teamB}`.toLowerCase().split(/\s+/).filter(Boolean);

  const batting = new Map<string, { runs: number; balls: number; fours: number; sixes: number }>();
  const bowling = new Map<string, { wickets: number; runs: number; legalBalls: number }>();
  const overs = new Map<number, { runs: number; wickets: number }>();
  let sixes = 0;
  let fours = 0;
  let extras = 0;
  let totalLegalBalls = 0;

  for (const row of rows) {
    const batter = String(row.batter);
    const bowler = String(row.bowler);
    const over = Number(row.over_number);
    const runs = Number(row.runs_batter);
    const extraRuns = Number(row.runs_extra);
    const extraType = row.extra_type ? String(row.extra_type) : null;
    const isLegal = Boolean(row.is_legal);
    const isWicket = Boolean(row.is_wicket);

    const b = batting.get(batter) ?? { runs: 0, balls: 0, fours: 0, sixes: 0 };
    b.runs += runs;
    if (extraType !== 'wide') b.balls += 1;
    if (runs === 4) {
      b.fours += 1;
      fours += 1;
    }
    if (runs === 6) {
      b.sixes += 1;
      sixes += 1;
    }
    batting.set(batter, b);

    const bw = bowling.get(bowler) ?? { wickets: 0, runs: 0, legalBalls: 0 };
    bw.runs += runs + (extraType === 'wide' || extraType === 'noball' ? extraRuns : 0);
    if (isLegal) {
      bw.legalBalls += 1;
      totalLegalBalls += 1;
    }
    if (isWicket) bw.wickets += 1;
    bowling.set(bowler, bw);

    const ov = overs.get(over) ?? { runs: 0, wickets: 0 };
    ov.runs += runs + extraRuns;
    if (isWicket) ov.wickets += 1;
    overs.set(over, ov);

    extras += extraRuns;
  }

  const s = (ball.score ?? { runs: 0, wickets: 0, overs: fmtOvers(totalLegalBalls), runRate: 0 }) as SummaryRecap['score'] & {
    runRate?: number;
  };
  const boundaryRuns = fours * 4 + sixes * 6;
  const topBat = [...batting].sort((a, b) => b[1].runs - a[1].runs || a[1].balls - b[1].balls)[0];
  const topOver = [...overs].sort((a, b) => b[1].runs - a[1].runs || a[0] - b[0])[0];
  const topBowl = [...bowling]
    .filter(([, st]) => st.wickets > 0)
    .sort((a, b) => b[1].wickets - a[1].wickets || a[1].runs - b[1].runs)[0];

  const topBatDetail = topBat
    ? `${topBat[0]} led the batting with ${topBat[1].runs} runs off ${topBat[1].balls} ${topBat[1].balls === 1 ? 'ball' : 'balls'}` +
      (topBat[1].fours || topBat[1].sixes
        ? ` (${topBat[1].fours} ${topBat[1].fours === 1 ? 'four' : 'fours'}, ${topBat[1].sixes} ${topBat[1].sixes === 1 ? 'six' : 'sixes'}).`
        : '.')
    : `Innings finished at ${s.runs}/${s.wickets} in ${s.overs} overs.`;

  const topOverDetail = topOver
    ? `Biggest over: over ${topOver[0]} went for ${topOver[1].runs} ${topOver[1].runs === 1 ? 'run' : 'runs'}` +
      (topOver[1].wickets > 0
        ? ` with ${topOver[1].wickets} ${topOver[1].wickets === 1 ? 'wicket' : 'wickets'}.`
        : ' without losing a wicket.')
    : `Overs bowled: ${s.overs}.`;

  const boundaryDetail =
    `Boundaries produced ${boundaryRuns} of the team's runs from ${fours} ${fours === 1 ? 'four' : 'fours'} and ${sixes} ${sixes === 1 ? 'six' : 'sixes'}` +
    (extras ? ` (plus ${extras} ${extras === 1 ? 'extra' : 'extras'}).` : '.');

  const bowlingDetail = topBowl
    ? `${topBowl[0]} led the attack with ${topBowl[1].wickets}/${topBowl[1].runs} in ${fmtOvers(topBowl[1].legalBalls)} overs.`
    : `No wickets fell as the innings closed on ${s.runs}/${s.wickets} in ${s.overs} overs.`;

  const facts = [topBatDetail, topOverDetail, boundaryDetail, bowlingDetail];

  const statsPayload = {
    innings: Number(ball.innings),
    total: `${s.runs}/${s.wickets}`,
    overs: s.overs,
    runRate: s.runRate ?? 0,
    topBatter: topBat ? { name: topBat[0], ...topBat[1] } : null,
    bestBowler: topBowl
      ? { name: topBowl[0], wickets: topBowl[1].wickets, runsConceded: topBowl[1].runs, overs: fmtOvers(topBowl[1].legalBalls) }
      : null,
    biggestOver: topOver ? { over: topOver[0], runs: topOver[1].runs, wickets: topOver[1].wickets } : null,
    fours,
    sixes,
    boundaryRuns,
    extras
  };

  const allowedNumbers = collectAllowedNumbers([
    Number(ball.innings),
    s.runs,
    s.wickets,
    s.overs,
    s.runRate ?? 0,
    fours,
    sixes,
    boundaryRuns,
    extras,
    topBat ? topBat[1].runs : 0,
    topBat ? topBat[1].balls : 0,
    topBat ? topBat[1].fours : 0,
    topBat ? topBat[1].sixes : 0,
    topBowl ? topBowl[1].wickets : 0,
    topBowl ? topBowl[1].runs : 0,
    topBowl ? fmtOvers(topBowl[1].legalBalls) : '0.0',
    topOver ? topOver[0] : 0,
    topOver ? topOver[1].runs : 0,
    topOver ? topOver[1].wickets : 0
  ]);

  const allowedNames = new Set(
    [...batting.keys(), ...bowling.keys()]
      .flatMap(n => n.toLowerCase().split(/\s+/))
      .concat(teamTokens)
      .concat([
        'innings',
        'over',
        'overs',
        'biggest',
        'boundaries',
        'boundary',
        'top',
        'wickets',
        'wicket',
        'runs',
        'run',
        'fours',
        'four',
        'sixes',
        'six',
        'extras',
        'extra',
        'attack',
        'batting',
        'bowling',
        'no',
        'all'
      ])
  );

  const res = await router.run(
    {
      task: 'summary',
      system: SUMMARY_SYSTEM_PROMPT,
      prompt: JSON.stringify(statsPayload),
      maxOutputTokens: 200,
      deadlineMs: 6000,
      temperature: 0.3,
      jsonMode: true
    },
    candidate =>
      Boolean(parseProseHighlights(candidate.text, allowedNumbers, allowedNames)) ||
      Boolean(parseLegacyIndices(candidate.text))
  );

  let highlights: string[] | null = null;
  if (res.outcome === 'success') {
    highlights = parseProseHighlights(res.text, allowedNumbers, allowedNames);
    if (!highlights) {
      const legacy = parseLegacyIndices(res.text);
      if (legacy) highlights = legacy.map(i => facts[i]);
    }
  }

  const fromModel = Boolean(highlights);
  const recap: SummaryRecap = {
    seq: Number(ball.seq),
    loop: Number(ball.loop),
    innings: Number(ball.innings),
    score: s,
    highlights: highlights ?? [facts[0], facts[1], facts[2]],
    source: fromModel ? 'model' : 'template',
    provider: fromModel ? res.provider : 'fallback',
    model: fromModel ? res.model : 'template-v1',
    generatedAt: new Date().toISOString()
  };

  await db.execute(sql`
    UPDATE matches SET recap=${JSON.stringify(recap)}
    WHERE id=${ball.matchId} AND coalesce((recap->>'seq')::bigint,0)<${ball.seq}
  `);
  return recap;
}
