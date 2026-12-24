// Pure cricket rules: no database, no clock, no randomness unless a rng is passed in.
// Everything here is unit-tested in test/cricket.test.ts.

export type ExtraType = 'none' | 'wide' | 'noball' | 'bye' | 'legbye';

// What the simulator rolls for one delivery.
export interface Delivery {
  runsOffBat: number;   // credited to the batter (0 for wides, byes, leg-byes)
  extraType: ExtraType;
  extraRuns: number;    // runs not off the bat: wide, no-ball, bye, leg-bye
  wicket: boolean;      // only ever true on a legal delivery
}

// One row of the `balls` table, in memory.
export interface BallRow {
  cycle: number;
  innings: number;
  over: number;         // 1-based, cricket convention
  ball: number | null;  // legal-ball number in the over (1-6); null for wides and no-balls
  legal: boolean;
  runsOffBat: number;
  extraType: ExtraType;
  extraRuns: number;
  wicket: boolean;
  batter: string;
  bowler: string;
  dismissed: string | null;
}

// Where the match is between two deliveries. Overs, balls and bowler are derived
// from the innings' balls, so they never drift out of step with the data.
export interface Positions {
  cycle: number;
  innings: number;
  striker: number;      // index into the batting side
  nonStriker: number;
  nextBat: number;      // next batter index to come in when a wicket falls
  target: number | null; // runs needed to win, set in innings 2 only
}

export const OVERS_PER_INNINGS = 5;
export const BALLS_PER_OVER = 6;
export const LEGAL_BALLS_PER_INNINGS = OVERS_PER_INNINGS * BALLS_PER_OVER; // 30
export const WICKETS_PER_INNINGS = 10; // all out: 11 batters, 10 dismissals

export function isLegal(extra: ExtraType): boolean {
  return extra !== 'wide' && extra !== 'noball';
}

export interface Scoreboard {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;      // "12.3" = 12 overs and 3 legal balls, not 12.3 as a decimal
  runRate: number;    // runs per over: runs / (legalBalls / 6)
  extras: number;
}

export function scoreboard(balls: BallRow[]): Scoreboard {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let extras = 0;
  for (const b of balls) {
    runs += b.runsOffBat + b.extraRuns;
    extras += b.extraRuns;
    if (b.wicket) wickets++;
    if (b.legal) legalBalls++;
  }
  const overs = `${Math.floor(legalBalls / BALLS_PER_OVER)}.${legalBalls % BALLS_PER_OVER}`;
  // Divide by the real number of overs (75 balls = 12.5 overs), not by the display value 12.3.
  const runRate = legalBalls === 0 ? 0 : Math.round((runs / (legalBalls / BALLS_PER_OVER)) * 100) / 100;
  return { runs, wickets, legalBalls, overs, runRate, extras };
}

// Weights for runs off the bat, summing to 100.
const RUN_WEIGHTS: Array<[runs: number, weight: number]> = [
  [0, 35], [1, 30], [2, 9], [3, 2], [4, 17], [6, 7],
];

function pickRuns(rng: () => number): number {
  let x = rng() * 100;
  for (const [runs, weight] of RUN_WEIGHTS) {
    if (x < weight) return runs;
    x -= weight;
  }
  return 0;
}

// Rolls one delivery. Roughly: 7% wides, 3% no-balls, 3% byes, 3% leg-byes,
// 8% wickets, the rest runs off the bat.
export function rollDelivery(rng: () => number = Math.random): Delivery {
  const r = rng();
  if (r < 0.07) return { runsOffBat: 0, extraType: 'wide', extraRuns: 1, wicket: false };
  if (r < 0.10) return { runsOffBat: pickRuns(rng), extraType: 'noball', extraRuns: 1, wicket: false };
  if (r < 0.13) return { runsOffBat: 0, extraType: 'bye', extraRuns: 1 + Math.floor(rng() * 2), wicket: false };
  if (r < 0.16) return { runsOffBat: 0, extraType: 'legbye', extraRuns: 1 + Math.floor(rng() * 2), wicket: false };
  if (r < 0.24) return { runsOffBat: 0, extraType: 'none', extraRuns: 0, wicket: true };
  return { runsOffBat: pickRuns(rng), extraType: 'none', extraRuns: 0, wicket: false };
}

export function startPositions(cycle = 1): Positions {
  return { cycle, innings: 1, striker: 0, nonStriker: 1, nextBat: 2, target: null };
}

export interface StepResult {
  ball: BallRow;
  next: Positions;
  inningsEnded: boolean;
  scoreAfter: Scoreboard;
}

// Applies one delivery to the match. `inningsBalls` are the balls already bowled in
// the current innings, in order. `batting` and `bowling` are the two sides' names.
export function step(
  pos: Positions,
  inningsBalls: BallRow[],
  d: Delivery,
  batting: string[],
  bowling: string[],
): StepResult {
  const before = scoreboard(inningsBalls);
  const legalBefore = before.legalBalls;
  const over = Math.floor(legalBefore / BALLS_PER_OVER) + 1;
  const legal = isLegal(d.extraType);
  const wicket = legal && d.wicket;
  const batter = batting[pos.striker];
  const bowler = bowling[(over - 1) % bowling.length];

  const ball: BallRow = {
    cycle: pos.cycle,
    innings: pos.innings,
    over,
    ball: legal ? (legalBefore % BALLS_PER_OVER) + 1 : null,
    legal,
    runsOffBat: d.runsOffBat,
    extraType: d.extraType,
    extraRuns: d.extraRuns,
    wicket,
    batter,
    bowler,
    dismissed: wicket ? batter : null,
  };

  let { striker, nonStriker, nextBat } = pos;

  // Batters run only on runs off the bat and on byes/leg-byes. A wide or no-ball's own
  // 1 run is not a run between the wickets.
  const runsRun = d.runsOffBat + (d.extraType === 'bye' || d.extraType === 'legbye' ? d.extraRuns : 0);
  let swap = runsRun % 2 === 1;

  const wicketsAfter = before.wickets + (wicket ? 1 : 0);
  if (wicket && wicketsAfter < WICKETS_PER_INNINGS) {
    // The new batter comes in at the striker's end.
    striker = nextBat;
    nextBat += 1;
  }

  const overEnds = legal && ball.ball === BALLS_PER_OVER;
  if (swap !== overEnds) {
    [striker, nonStriker] = [nonStriker, striker];
  }

  const after = scoreboard([...inningsBalls, ball]);
  const allOut = after.wickets >= WICKETS_PER_INNINGS;
  const oversDone = after.legalBalls >= LEGAL_BALLS_PER_INNINGS;
  const chased = pos.target !== null && after.runs >= pos.target;

  if (allOut || oversDone || chased) {
    if (pos.innings === 1) {
      return {
        ball,
        inningsEnded: true,
        scoreAfter: after,
        next: { cycle: pos.cycle, innings: 2, striker: 0, nonStriker: 1, nextBat: 2, target: after.runs + 1 },
      };
    }
    // Innings 2 is over: the demo match loops to a new cycle with the next innings 1.
    return {
      ball,
      inningsEnded: true,
      scoreAfter: after,
      next: { cycle: pos.cycle + 1, innings: 1, striker: 0, nonStriker: 1, nextBat: 2, target: null },
    };
  }

  return {
    ball,
    inningsEnded: false,
    scoreAfter: after,
    next: { cycle: pos.cycle, innings: pos.innings, striker, nonStriker, nextBat, target: pos.target },
  };
}
