import { describe, expect, it } from 'vitest';
import { mat4, quat, type Mat4 } from '../../src/math/mat';
import { v3, type Vec3 } from '../../src/math/vec';
import type { Hit } from '../../src/outdoor/damage';
import { Panels, type Carrier } from '../../src/outdoor/panels';
import { PANELS, SOLID, type Panel } from '../../src/outdoor/pieces';

const dice = (a = 7) => () => ((a = (a * 16807) % 2147483647) - 1) / 2147483646;
const nose = (speed: number, x = -0.4): Hit => ({ at: [x, 0.5, -1.98], way: [0, 0, 1], speed, rub: 1, width: 0.16 });
const flat = () => 0;
/** A car that drives straight ahead from the middle of the world. */
class Driven implements Carrier {
  body: Mat4 = mat4.identity();
  velocity: Vec3 = [0, 0, 0];
  yaw = 0;
  constructor(speed = 0) {
    this.velocity = [0, 0, -speed];
  }
  go(p: Panels, seconds: number, ground = flat): this {
    for (let t = 0; t < seconds; t += 1 / 60) {
      this.body[14]! += this.velocity[2] / 60;
      p.step(1 / 60, this, ground);
    }
    return this;
  }
}
const middle = (p: Panels, car: Carrier, name: Panel): Vec3 => {
  const { lo, hi } = SOLID[name];
  return mat4.point(p.places(car.body)[PANELS.indexOf(name)]!, v3.scale(v3.add(lo, hi), 0.5));
};
const lowest = (p: Panels, car: Carrier, name: Panel): number => {
  const m = p.places(car.body)[PANELS.indexOf(name)]!;
  const { lo, hi } = SOLID[name];
  return Math.min(...Array.from({ length: 8 }, (_, c) => mat4.point(m, [c & 1 ? hi[0] : lo[0], c & 2 ? hi[1] : lo[1], c & 4 ? hi[2] : lo[2]])[1]));
};

describe('parts of the car that come loose', () => {
  it('stay where they are after a light knock', () => {
    const [p, car] = [new Panels(dice()), new Driven()];
    p.hit(nose(2), car);
    car.go(p, 0.5);
    expect(p.whole).toBe(true);
    for (const m of p.places(car.body)) expect([...m]).toEqual([...car.body]);
  });
  it('a harder blow to the nose leaves the bumper hanging by its other end, down to the road', () => {
    const [p, car] = [new Panels(dice()), new Driven()];
    p.hit(nose(9.5), car);
    expect(p.state('front bumper')).toBe('loose');
    expect(p.state('rear bumper')).toBe('fixed');
    expect(p.state('spoiler')).toBe('fixed');
    car.go(p, 2);
    const m = p.places(car.body)[PANELS.indexOf('front bumper')]!;
    const [hit, held] = [mat4.point(m, [-0.76, 0.4, -1.8]), mat4.point(m, [0.76, 0.4, -1.8])];
    expect(hit[1]).toBeLessThan(0.3);
    expect(held[1]).toBeGreaterThan(0.33);
    expect(lowest(p, car, 'front bumper')).toBeGreaterThan(-0.03);
  });
  it('a bumper that drags on the road comes off in the end and stays behind', () => {
    const [p, car] = [new Panels(dice()), new Driven()];
    p.hit(nose(9.5), car);
    car.velocity = [0, 0, -14];
    car.go(p, 30);
    expect(p.state('front bumper')).toBe('off');
    expect(p.takeFalls().some((f) => f.what === 'off')).toBe(true);
    expect(middle(p, car, 'front bumper')[2]).toBeGreaterThan(car.body[14]! + 5);
  });
  it('a hard crash tears bumper and lamps off, and the bonnet springs open but stays on', () => {
    const [p, car] = [new Panels(dice()), new Driven()];
    p.hit(nose(16, -0.2), car);
    expect(p.state('front bumper')).toBe('off');
    expect(p.state('lamps')).toBe('off');
    expect(p.state('bonnet')).toBe('loose');
    for (let i = 0; i < 5; i++) p.hit(nose(20), car);
    expect(p.state('bonnet')).toBe('loose');
    car.go(p, 1);
    const front = mat4.point(p.places(car.body)[0]!, [0, 0.76, -1.88]);
    expect(front[1]).toBeGreaterThan(0.78);
    expect(front[1]).toBeLessThan(0.95);
  });
  it('what has come off falls, lies still on the ground and not in it', () => {
    const [p, car] = [new Panels(dice()), new Driven()];
    p.hit(nose(16, -0.2), car);
    car.go(p, 5);
    for (const name of ['front bumper', 'lamps'] as const) {
      const was = middle(p, car, name);
      expect(lowest(p, car, name)).toBeGreaterThan(-0.05);
      expect(lowest(p, car, name)).toBeLessThan(0.03);
      expect(was[1]).toBeLessThan(0.45);
      car.go(p, 1);
      expect(v3.dist(middle(p, car, name), was)).toBeLessThan(0.02);
    }
  });
  it('the car does not drive through a bumper that lies before it', () => {
    const [p, car] = [new Panels(dice()), new Driven()];
    p.hit(nose(16, -0.2), car);
    car.go(p, 3);
    car.velocity = [0, 0, -6];
    for (let i = 0; i < 20; i++) {
      car.go(p, 0.1);
      const q = mat4.point(mat4.invert(car.body), middle(p, car, 'front bumper'));
      expect(Math.abs(q[0]) < 0.7 && Math.abs(q[2]) < 1.7).toBe(false);
    }
  });
  it('mirrors go when something passes close along the side, the other one stays', () => {
    const [p, car] = [new Panels(dice()), new Driven()];
    p.hit({ at: [0.86, 0.6, -0.65], way: [-1, 0, 0], speed: 2.5, rub: 12, width: 0.13 }, car);
    expect(p.state('mirror right')).not.toBe('fixed');
    expect(p.state('mirror left')).toBe('fixed');
  });
  it('the spoiler goes when the car comes down on the back of its roof', () => {
    const [p, car] = [new Panels(dice()), new Driven()];
    p.hit({ at: [0.4, 1.3, 1.1], way: [0, -1, 0], speed: 6.5, rub: 3, width: 0.3, flat: true }, car);
    expect(p.state('spoiler')).toBe('off');
    expect(p.state('front bumper')).toBe('fixed');
  });
  it('are back in their places after a repair', () => {
    const [p, car] = [new Panels(dice()), new Driven()];
    p.hit(nose(16, -0.2), car);
    car.go(p, 1);
    p.repair();
    expect(p.whole).toBe(true);
    expect(p.takeFalls()).toEqual([]);
  });
  it('hang upside down as well when the car lies on its roof', () => {
    const [p, car] = [new Panels(dice()), new Driven()];
    car.body = mat4.compose([0, 1.3, 0], quat.axisAngle([0, 0, 1], Math.PI));
    p.hit(nose(9.5), car);
    car.go(p, 1);
    for (const m of p.places(car.body)) for (const x of m) expect(Number.isFinite(x)).toBe(true);
  });
});
