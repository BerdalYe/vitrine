import { describe, expect, it } from 'vitest';
import { MARK_FLOATS, Trail, type Mark } from '../../src/outdoor/trail';

const mark = (x: number, z: number, o: Partial<Mark> = {}): Mark => ({ a: [x, z], b: [x + 0.3, z], depth: 0.17, heap: 0.06, half: 0.1, pack: 1, ...o });
const out = new Float32Array(200 * MARK_FLOATS);
const all = [[-1000, -1000, 1000, 1000]];

describe('the trail through the snow', () => {
  it('is still there when one comes back', () => {
    const t = new Trail();
    for (let i = 0; i < 40; i++) t.add(0, mark(i * 30, 5));
    expect(t.within([[295, 0, 305, 10]], out)).toBe(1);
    expect(out[0]).toBe(300);
    expect(out[4]).toBeCloseTo(0.17);
    expect(t.within([[295, 40, 305, 50]], out)).toBe(0);
  });
  it('makes one piece of several that go straight on, but not round a bend', () => {
    const t = new Trail();
    for (let i = 0; i < 6; i++) t.add(0, { ...mark(0, 0), a: [i * 0.1, 0], b: [(i + 1) * 0.1, 0] });
    expect(t.count).toBe(1);
    t.add(0, { ...mark(0, 0), a: [0.6, 0], b: [0.65, 0.1] });
    expect(t.count).toBe(2);
    // Another wheel has a track of its own.
    t.add(1, mark(0.65, 0.1));
    expect(t.count).toBe(3);
  });
  it('fills up with new snow, the shallow parts first', () => {
    const t = new Trail();
    t.add(0, mark(0, 0));
    t.add(1, mark(0, 2, { depth: 0.015, heap: 0.01 }));
    t.fallen = 0.05;
    t.add(2, mark(0, 4));
    expect(t.within(all, out)).toBe(2);
    expect(out[4]).toBeCloseTo(0.12);
    expect(out[8]).toBeLessThan(0.7);
    expect(out[MARK_FLOATS + 4]).toBeCloseTo(0.17);
    t.fallen = 0.3;
    expect(t.within(all, out)).toBe(0);
  });
  it('forgets the oldest when it knows too many', () => {
    const t = new Trail(10);
    for (let i = 0; i < 25; i++) t.add(0, mark(i * 5, 0));
    expect(t.count).toBe(10);
    expect(t.within(all, out)).toBe(10);
    expect(out[0]).toBe(75);
    expect(out[9 * MARK_FLOATS]).toBe(120);
  });
  it('tells a wheel that others have been there, not that it stands there itself', () => {
    const t = new Trail();
    t.press(-10.1, 7.3, 0.17, 1);
    expect(t.pressed(-10.1, 7.3, 1.1)).toBe(0);
    expect(t.pressed(-10.1, 7.3, 4)).toBeCloseTo(0.17);
    expect(t.pressed(-10.1 + 64, 7.3, 4)).toBe(0);
    t.press(-10.1, 7.3, 0.17, 3.9);
    expect(t.pressed(-10.1, 7.3, 4)).toBeCloseTo(0.17);
    t.fallen = 0.1;
    expect(t.pressed(-10.1, 7.3, 4)).toBeCloseTo(0.07);
  });
});
