export const ROSTERS: Record<string, readonly string[]> = {
  India: [
    'Rohit Sharma',
    'Yashasvi Jaiswal',
    'Virat Kohli',
    'Suryakumar Yadav',
    'Sanju Samson',
    'Hardik Pandya',
    'Ravindra Jadeja',
    'Axar Patel',
    'Kuldeep Yadav',
    'Jasprit Bumrah',
    'Mohammed Siraj',
  ],
  Australia: [
    'Travis Head',
    'David Warner',
    'Mitchell Marsh',
    'Glenn Maxwell',
    'Marcus Stoinis',
    'Matthew Wade',
    'Cameron Green',
    'Pat Cummins',
    'Mitchell Starc',
    'Adam Zampa',
    'Josh Hazlewood'
  ]
};

export function playerName(team: string, slot: number) {
  const squad = ROSTERS[team];
  if (!squad) return `${team} ${slot}`;
  const index = Math.min(Math.max(Math.trunc(slot) - 1, 0), squad.length - 1);
  return squad[index];
}

export const fresh = () => ({ runs: 0, wickets: 0, legalBalls: 0, striker: 1, partner: 2, freeHit: false });
type State = ReturnType<typeof fresh>;
type Extra = 'wide' | 'noball' | 'bye' | 'legbye' | null;
export type Outcome = { bat: number; extra: Extra; wicket: boolean };

export function randomDelivery(freeHit: boolean): Outcome {
  const n = Math.random();
  const extra = n < .03 ? 'wide' : n < .05 ? 'noball' : n < .06 ? 'bye' : n < .07 ? 'legbye' : null;
  const wicket = !freeHit && !extra && n < .115;
  const bat = wicket || (extra && extra !== 'noball') ? 0 :
    [0,0,0,1,1,1,1,2,2,3,4,4,6][Math.floor(Math.random()*13)];
  return { bat, extra, wicket };
}

export function score({ runs, wickets, legalBalls }: State) {
  return { runs, wickets, legalBalls, overs: Math.floor(legalBalls/6) + '.' + legalBalls%6,
    runRate: legalBalls ? Number((runs*6/legalBalls).toFixed(2)) : 0 };
}

export function play(prev: State, outcome = randomDelivery(prev.freeHit)) {
  const { bat, extra, wicket } = outcome;
  const legal = extra !== 'wide' && extra !== 'noball';
  const extras = Number(Boolean(extra));
  const next = { ...prev, runs: prev.runs + bat + extras, wickets: prev.wickets + Number(wicket),
    legalBalls: prev.legalBalls + Number(legal), freeHit: extra === 'noball' || (!legal && prev.freeHit) };
  if (wicket) next.striker = next.wickets + 2;
  const changeEnds = () => { [next.striker, next.partner] = [next.partner, next.striker]; };
  if ((bat + (legal ? extras : 0)) % 2) changeEnds();
  if (legal && next.legalBalls % 6 === 0) changeEnds();
  return { next, legal, extras, bat, extra, wicket };
}
