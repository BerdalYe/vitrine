import { clamp, lerp, smooth } from '../math/vec';
import { GRIP } from './terrain';
import type { Controls, Drive } from './drive';
import type { Road, RoadPoint } from './road';
import { Route } from './route';

/** Where a road ends, one turns off or stops: as slowly as through a bend of this radius, metres. */
const END = 13;

/** How sharply the road falls away here, as one over a radius: over a crest the car gets light, and flies if it is too fast. */
export function crest(road: Road, s: number): number {
  const [a, b, c] = [road.sample(road.y, s - 7), road.sample(road.y, s), road.sample(road.y, s + 7)];
  return Math.max(0, (2 * b - a - c) / 49);
}

/**
 * The fastest the car can go now and still make every bend and crest ahead, m/s. `nerve` is the share of the grip to use,
 * `way` -1 against the direction of the road.
 */
export function paceFor(car: Drive, road: Road, along: number, way: number, nerve: number, slowing: number): number {
  const v = Math.max(car.speed, 0);
  const grip = lerp(GRIP.road, GRIP.lake, car.wheels[0]!.footing.lake);
  let want = 1e3;
  for (let s = 0; s < 8 + (v * v) / slowing / 1.6; s += 4) {
    const at = along + way * s;
    const over = !road.closed && (at < 0 || at > road.length);
    const bend = over ? 1 / END : Math.abs(road.sample(road.bend, at));
    let corner = Math.sqrt((nerve * grip * 9.81) / Math.max(bend, 1e-4));
    // The faster, the further the car goes before anybody can answer: more is kept in reserve.
    corner *= 1 - 0.2 * smooth(16, 34, corner);
    if (!over) corner = Math.min(corner, Math.sqrt((0.55 * 9.81) / Math.max(crest(road, at), 1e-4)));
    want = Math.min(want, Math.sqrt(corner * corner + 2 * slowing * Math.max(0, s - 4)));
    if (over) break;
  }
  return want;
}

/** Which way along its road the car faces: 1, -1, or 0 when it stands across. */
export function facing(car: Drive): number {
  const p = car.road.at(car.along);
  const on = car.heading[0] * p.tx + car.heading[2] * p.tz;
  return Math.abs(on) < 0.6 ? 0 : Math.sign(on);
}

/** Looks after people who keep the gas down: eases off, and brakes if it must, before a bend that would throw them out. */
export class Guard {
  /** 1 helps, 0 leaves everything to the driver. */
  strength = 1;
  private readonly out: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

  constructor(private readonly car: Drive) {}

  ease(c: Controls): Controls {
    const { car, out } = this;
    Object.assign(out, { rim: undefined, gate: undefined, clutch: undefined }, c);
    const v = car.speed;
    if (!this.strength || v < 8 || c.handbrake > 0 || Math.abs(car.aside) > 7) return out;
    // Only for those who follow the road, one way or the other.
    const way = facing(car);
    if (!way) return out;
    // The ruts lead the wheels a little of the way round, unless the driver pulls the other way, or holds a real wheel.
    const { road } = car;
    const bend = way * road.sample(road.bend, car.along + way * v * 0.25);
    const lead = c.rim !== undefined ? 0 : car.stickFor(bend, v) * 0.45 * smooth(5.5, 3, Math.abs(car.aside));
    out.steer = clamp(c.steer + this.strength * lead * (lead * c.steer < 0 ? Math.max(0, 1 - 2.5 * Math.abs(c.steer)) : 1), -1, 1);
    const over = v - paceFor(car, road, car.along, way, 0.8, 5.2);
    // Whoever has run wide at speed lifts off until the car is back in the lane: the next bank may begin any moment.
    const wide = v - lerp(70, 27, smooth(1.9, 2.9, Math.abs(car.aside)));
    out.throttle *= 1 - this.strength * smooth(-1, 1.2, Math.max(over, wide));
    out.brake = Math.max(out.brake, this.strength * 0.75 * smooth(0.6, 4, over));
    return out;
  }
}

/** Drives the car through the land by itself: for the opening film, for visitors who only watch, and for tests. */
export class Pilot {
  /** Share of the available grip it dares to use. */
  nerve = 0.72;
  /** Never faster than this, m/s. */
  top = 27;
  private route: Route;
  /** Where the car was when it last had the wheel. */
  private last: [number, number] = [1e9, 1e9];

  constructor(private readonly car: Drive) {
    this.route = new Route(car.terrain.land.roads);
  }

  /** Finds its way in the land that the car is in now. */
  settle(): void {
    this.route = new Route(this.car.terrain.land.roads);
  }

  /** The place some metres further on the way it is taking, or that the road takes when somebody else drives. */
  ahead(metres: number): RoadPoint & { bend: number } {
    const { car, route } = this;
    if (this.awake()) {
      const { way, s } = route.follow(car.position[0], car.position[2]);
      return { ...way.at(s + metres), bend: way.sample(way.bend, s + metres) };
    }
    const dir = facing(car) || 1;
    const p = car.road.at(car.along + dir * metres);
    return { ...p, tx: p.tx * dir, tz: p.tz * dir, bend: dir * car.road.sample(car.road.bend, car.along + dir * metres) };
  }

  /** True while it is the one who drives. */
  private awake(): boolean {
    const [x, , z] = this.car.position;
    return !!this.route.way && Math.hypot(x - this.last[0], z - this.last[1]) < 3;
  }

  controls(): Controls {
    const { car, route } = this;
    const [x, , z] = car.position;
    const h = car.heading;
    const v = Math.max(car.speed, 0);
    if (!this.awake()) route.begin(car.road, car.along, x, z, h[0], h[2]);
    this.last = [x, z];
    let { way, s, d } = route.follow(x, z);
    if (Math.abs(d) > 9) {
      route.begin(car.road, car.along, x, z, h[0], h[2]);
      ({ way, s, d } = route.follow(x, z));
    }
    const p = way.at(s + 6 + v * 0.75);
    const to = [p.x - x, p.z - z] as const;
    const forward = to[0] * h[0] + to[1] * h[2];
    const right = -to[0] * h[2] + to[1] * h[0];
    // The circle through the car and that place.
    const steer = car.stickFor((2 * right) / (forward * forward + right * right), Math.max(v, 3));
    // The slowest bend within braking distance sets the pace.
    let want = Math.min(this.top, paceFor(car, way, s, 1, this.nerve, 2.6));
    if (Math.abs(d) > 3.4) want = Math.min(want, 11);
    const gap = want - v;
    return { throttle: clamp(gap * 0.45 + 0.12, 0, 1), brake: gap < -1.2 ? clamp(-gap * 0.16) : 0, steer, handbrake: 0 };
  }
}
