import { OVERS_PER_INNINGS } from './cricket';

export const BUCKETS = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof BUCKETS)[number];

export interface OverTarget {
  cycle: number;
  innings: number;
  over: number;
}

export function nextPredictableOver(
  position: Pick<OverTarget, 'cycle' | 'innings'>,
  latest: OverTarget | undefined,
): OverTarget {
  if (!latest || latest.cycle !== position.cycle || latest.innings !== position.innings) {
    return { ...position, over: 1 };
  }
  if (latest.over < OVERS_PER_INNINGS) return { ...position, over: latest.over + 1 };
  if (position.innings === 1) return { cycle: position.cycle, innings: 2, over: 1 };
  return { cycle: position.cycle + 1, innings: 1, over: 1 };
}

export function pointsFor(predicted: Bucket, runs: number) {
  const actual = runs <= 5 ? 0 : runs <= 10 ? 1 : 2;
  const distance = Math.abs(BUCKETS.indexOf(predicted) - actual);
  return distance === 0 ? 10 : distance === 1 ? 3 : 0;
}
