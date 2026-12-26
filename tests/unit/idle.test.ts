import { describe, expect, it } from 'vitest';
import { Idle } from '../../src/outdoor/idle';

const run = (seconds: number, near: [number, number] | null, each: (w: Idle['now'], t: number) => void, dt = 1 / 60) => {
  const idle = new Idle();
  for (let t = 0; t < seconds; t += dt) each(idle.step(dt, near), t);
};

describe('somebody who waits', () => {
  it('looks ahead, at whoever watches, and elsewhere', () => {
    const seen = { ahead: 0, near: 0, far: 0 };
    run(90, [-0.7, 0.05], ({ look: [x, y] }) => {
      if (Math.abs(x - 0.05) < 0.03 && y < -0.1) seen.ahead++;
      else if (Math.abs(x + 0.7) < 0.03 && Math.abs(y - 0.05) < 0.03) seen.near++;
      else if (x > 0.3 || x < -0.8) seen.far++;
    });
    // Seconds, of 90.
    for (const n of Object.values(seen)) expect(n / 60).toBeGreaterThan(6);
  });

  it('turns the head, holds it still, and never swings over', () => {
    let last = [0, 0];
    let [still, most] = [0, 0];
    run(60, [0.5, 0], ({ look }) => {
      const v = Math.hypot(look[0] - last[0]!, look[1] - last[1]!) * 60;
      if (v < 0.05) still++;
      most = Math.max(most, v);
      last = [...look];
      expect(Math.abs(look[0])).toBeLessThan(1.02);
      expect(look[1]).toBeGreaterThan(-0.15);
    });
    expect(still / 3600).toBeGreaterThan(0.4);
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThan(5);
  });

  it('moves smoothly, also when pictures come slowly', () => {
    for (const dt of [1 / 144, 1 / 15]) {
      let before: number[] | null = null;
      run(40, null, (w) => {
        const now = [w.weight * 20, w.shrug * 20, w.look[0], w.look[1]];
        if (before) now.forEach((x, i) => expect(Math.abs(x - before![i]!)).toBeLessThan(6 * dt));
        before = now;
        expect(Object.values(w).flat().every(Number.isFinite)).toBe(true);
      }, dt);
    }
  });

  it('breathes out for about a third of each breath', () => {
    let out = 0;
    run(37, null, ({ breath }) => void (out += breath > 0 ? 1 : 0));
    expect(out / 60 / 37).toBeCloseTo(0.36, 1);
  });
});
