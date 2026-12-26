import { describe, expect, it } from 'vitest';
import { anglesAt, BEATS } from '../../examples/watch/movement';
import { TRAIN } from '../../examples/watch/parts';

const TAU = Math.PI * 2;
const { barrel, center, third, fourth, escape } = TRAIN;
/** Position inside one tooth pitch at the point where two wheels touch: 0 is the middle of a tooth, 0.5 a gap. */
const phase = (direction: number, turn: number, teeth: number) => {
  const x = ((direction - turn) * teeth) / TAU;
  return x - Math.floor(x);
};
describe('the movement', () => {
  it('meets every tooth with a gap, at any time of day', () => {
    const pairs = [['barrel', barrel, 'center', center], ['center', center, 'third', third], ['third', third, 'fourth', fourth], ['fourth', fourth, 'escape', escape]] as const;
    for (let s = 0; s < 86400; s += 1234.567) {
      const a = anglesAt(s);
      for (const [from, A, to, B] of pairs) {
        const line = Math.atan2(B.at[1]! - A.at[1]!, B.at[0]! - A.at[0]!);
        const sum = phase(line, a[from], A.teeth) + phase(line + Math.PI, a[to], B.pinion);
        expect(Math.abs(sum - Math.round(sum - 0.5) - 0.5), `${from} and ${to} at ${s}`).toBeLessThan(1e-6);
      }
    }
  });
  it('turns the fourth wheel once a minute through its gears alone', () => {
    expect(anglesAt(660).fourth - anglesAt(600).fourth).toBeCloseTo(TAU, 6);
    expect(anglesAt(660).third - anglesAt(600).third).toBeLessThan(0);
  });
  it('lets half a tooth of the escape wheel by with each beat', () => {
    expect(Math.abs(anglesAt(10 + 1 / BEATS).escape - anglesAt(10).escape)).toBeCloseTo(TAU / escape.teeth / 2, 6);
  });
  it('spaces wheels by the size of their teeth', () => {
    const gap = (A: { at: readonly number[] }, B: { at: readonly number[] }) => Math.hypot(A.at[0]! - B.at[0]!, A.at[1]! - B.at[1]!);
    for (const [A, B] of [[barrel, center], [center, third], [third, fourth], [fourth, escape]] as const)
      expect(gap(A, B)).toBeCloseTo(A.r * (1 + B.pinion / A.teeth), 2);
  });
  it('shows ten past ten', () => {
    const a = anglesAt(10 * 3600 + 10 * 60);
    expect([a.hour / TAU * 12, a.minute / TAU * 60 % 60, a.second / TAU * 60 % 60].map((x) => +x.toFixed(3))).toEqual([10.167, 10, 0]);
  });
});
