import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BallRow, Delivery, Positions, rollDelivery, scoreboard, startPositions, step,
} from '../src/game/cricket';

const BAT = ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'B9', 'B10', 'B11'];
const BOWL = ['W1', 'W2', 'W3', 'W4', 'W5'];

const dot: Delivery = { runsOffBat: 0, extraType: 'none', extraRuns: 0, wicket: false };
const run = (n: number): Delivery => ({ runsOffBat: n, extraType: 'none', extraRuns: 0, wicket: false });
const wide: Delivery = { runsOffBat: 0, extraType: 'wide', extraRuns: 1, wicket: false };
const noball = (n: number): Delivery => ({ runsOffBat: n, extraType: 'noball', extraRuns: 1, wicket: false });
const bye = (n: number): Delivery => ({ runsOffBat: 0, extraType: 'bye', extraRuns: n, wicket: false });
const wicket: Delivery = { runsOffBat: 0, extraType: 'none', extraRuns: 0, wicket: true };

// Plays a script of deliveries through the state machine, starting from the given positions.
function play(script: Delivery[], start: Positions = startPositions(), balls: BallRow[] = []) {
  let pos = start;
  const all: BallRow[] = [...balls];
  const results = [];
  for (const d of script) {
    const sides = pos.innings === 1 ? { batting: BAT, bowling: BOWL } : { batting: BOWL, bowling: BAT };
    const r = step(pos, all.filter((b) => b.cycle === pos.cycle && b.innings === pos.innings), d, sides.batting, sides.bowling);
    all.push(r.ball);
    results.push(r);
    pos = r.next;
  }
  return { pos, all, results, last: results[results.length - 1] };
}

// ---------- scoreboard ----------

test('six legal balls make one full over', () => {
  const s = scoreboard(play(Array.from({ length: 6 }, () => run(1))).all);
  assert.equal(s.legalBalls, 6);
  assert.equal(s.overs, '1.0');
  assert.equal(s.runs, 6);
});

test('wides and no-balls do not advance the over; byes do', () => {
  const { all } = play([wide, noball(0), bye(2), dot]);
  const s = scoreboard(all);
  assert.equal(s.legalBalls, 2, 'bye and dot are legal, wide and no-ball are not');
  assert.equal(s.overs, '0.2');
});

test('extras count towards the team total but not the batter', () => {
  const { all } = play([wide, bye(4), noball(2)]);
  const s = scoreboard(all);
  assert.equal(s.runs, 1 + 4 + 1 + 2);
  assert.equal(s.extras, 1 + 4 + 1);
  assert.equal(all[1].runsOffBat, 0, 'bye runs are not credited to the batter');
  assert.equal(all[2].runsOffBat, 2, 'no-ball runs off the bat are credited to the batter');
});

test('overs display legal balls as 12.3 for 75 balls, and run rate uses 12.5 overs', () => {
  // 75 legal balls, 120 runs: 12.3 is "12 overs and 3 balls", i.e. 12.5 overs.
  const balls: BallRow[] = Array.from({ length: 75 }, () => ({
    cycle: 1, innings: 1, over: 1, ball: 1, legal: true, runsOffBat: 0, extraType: 'none' as const,
    extraRuns: 0, wicket: false, batter: 'B1', bowler: 'W1', dismissed: null,
  }));
  balls[0].runsOffBat = 120;
  const s = scoreboard(balls);
  assert.equal(s.overs, '12.3');
  assert.equal(s.runRate, 9.6, '120 / 12.5, not 120 / 12.3 = 9.76');
});

test('zero legal balls gives run rate 0, not NaN', () => {
  assert.equal(scoreboard([]).runRate, 0);
});

// ---------- state machine ----------

test('a wide keeps the same over and gets no ball number', () => {
  const r = play([wide]).results[0];
  assert.equal(r.ball.over, 1);
  assert.equal(r.ball.ball, null);
  assert.equal(r.ball.legal, false);
});

test('the sixth legal ball ends the over: next ball is over 2, new bowler, strike switches', () => {
  const { results } = play([dot, dot, dot, dot, dot, dot, dot]);
  assert.equal(results[5].ball.ball, 6);
  assert.equal(results[6].ball.over, 2);
  assert.equal(results[6].ball.bowler, 'W2', 'bowler changes every over');
  assert.equal(results[6].ball.batter, 'B2', 'strike switched at the end of the over');
});

test('odd runs switch strike, even runs keep it', () => {
  const odd = play([run(1), dot]).results[1].ball.batter;
  const even = play([run(2), dot]).results[1].ball.batter;
  assert.equal(odd, 'B2');
  assert.equal(even, 'B1');
});

test('a wicket brings the next batter in at the striker end and records the dismissal', () => {
  const { results } = play([wicket, dot]);
  assert.equal(results[0].ball.dismissed, 'B1');
  assert.equal(results[1].ball.batter, 'B3');
});

test('innings 1 ends after 30 legal balls and sets the target for innings 2', () => {
  const script = Array.from({ length: 30 }, () => run(1));
  const { pos, results } = play(script);
  assert.equal(results[29].inningsEnded, true);
  assert.equal(pos.innings, 2);
  assert.equal(pos.target, 31, 'target is first innings runs + 1');
});

test('innings 2 ends as soon as the target is reached, and the cycle moves on', () => {
  const start: Positions = { cycle: 1, innings: 2, striker: 0, nonStriker: 1, nextBat: 2, target: 5 };
  const short = play([run(4)], start);
  assert.equal(short.last.inningsEnded, false, 'after 4 runs, target 5 not yet reached');
  assert.equal(short.pos.cycle, 1);
  const chase = play([run(4), run(1)], start);
  assert.equal(chase.last.inningsEnded, true, 'the 5th run reaches the target');
  assert.equal(chase.pos.cycle, 2, 'a new cycle starts with innings 1');
  assert.equal(chase.pos.innings, 1);
  assert.equal(chase.pos.target, null);
});

test('ten wickets end the innings even with overs left', () => {
  const script = Array.from({ length: 10 }, () => wicket);
  const { results, pos } = play(script);
  assert.equal(results[9].inningsEnded, true);
  assert.equal(pos.innings, 2, 'all out moves to innings 2');
  assert.equal(pos.target, 1, 'target is 0 + 1');
});

test('an innings cut short mid-over records the partial over, for the void rule', () => {
  // 2 full overs and 3 dots (15 legal balls), then 10 wickets: all out on legal ball 25,
  // which is ball 1 of over 5. Over 5 is incomplete, so the void rule applies to it.
  const script: Delivery[] = [
    ...Array.from({ length: 15 }, () => dot),
    ...Array.from({ length: 10 }, () => wicket),
  ];
  const { results, pos } = play(script);
  const endBall = results[results.length - 1].ball;
  assert.equal(results[results.length - 1].inningsEnded, true);
  assert.equal(pos.innings, 2);
  assert.equal(endBall.over, 4 + 1, 'the 25th legal ball is in over 5');
  assert.equal(endBall.ball, 1, 'and it is only the first ball of that over');
});

test('a wicket on a wide is not a wicket: the roll never produces one, and step refuses it', () => {
  const r = play([{ runsOffBat: 0, extraType: 'wide', extraRuns: 1, wicket: true }]).results[0];
  assert.equal(r.ball.wicket, false);
  assert.equal(r.ball.dismissed, null);
});

// ---------- roll ----------

test('rollDelivery uses the rng: low values give wides, high values give runs', () => {
  assert.equal(rollDelivery(() => 0.01).extraType, 'wide');
  assert.equal(rollDelivery(() => 0.20).wicket, true);
  const high = rollDelivery(() => 0.99);
  assert.equal(high.wicket, false);
  assert.equal(high.extraType, 'none');
});

test('rollDelivery only produces wickets on legal deliveries', () => {
  for (let i = 0; i < 2000; i++) {
    const d = rollDelivery();
    if (d.wicket) assert.equal(d.extraType, 'none');
  }
});
