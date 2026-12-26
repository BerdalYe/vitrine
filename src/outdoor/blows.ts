import { clamp, smooth } from '../math/vec';
import type { Hit } from './damage';

/** What a car lets one hear besides rolling: what it ran into, a landing, a hole in the road, unburnt fuel in the exhaust. */
export type BlowKind = 'snow' | 'tree' | 'metal' | 'landing' | 'bump' | 'bang';
export interface Blow { what: BlowKind; /** 0..1 */ hard: number }

/** How the car is at this moment. */
export interface Felt {
  hits: readonly Hit[];
  /** Speed into and along a bank of snow, m/s. */
  bank: { into: number; along: number };
  /** How hard each wheel is pressed onto the road, 1 for a car that stands. */
  pressed: readonly number[];
  speed: number;
  rpm: number;
  /** What the motor is asked for, 0..1, and whether it keeps its turbo awake with fuel. */
  load: number;
  antilag: boolean;
}

/** Hardest speed of each, m/s, that still makes a difference, and how soon the same may be heard again, seconds. */
const FULL = { snow: 11, tree: 11, metal: 9 };
const REST: Record<BlowKind, number> = { snow: 0.45, tree: 0.3, metal: 0.22, landing: 0.5, bump: 0.32, bang: 0 };
/** A bank takes this long to stop what goes into it; the hardest moment of it is what one hears. */
const SINKS = 0.05;
/** A flight shorter than this is a hole in the road, a longer one a jump. */
const FLIES = 0.14;
const NOTHING = 0.05;

/**
 * Turns what happens to the car, which goes on for many moments, into single things to hear. While it leans against a tree nothing
 * new is heard, unless it gets clearly worse.
 */
export class Blows {
  /** How loudly something is dragged along the side of the car, 0..1. */
  scrape = 0;
  private readonly since: Record<BlowKind, number> = { snow: 9, tree: 9, metal: 9, landing: 9, bump: 9, bang: 9 };
  private readonly last: Record<BlowKind, number> = { snow: 0, tree: 0, metal: 0, landing: 0, bump: 0, bang: 0 };
  /** Snow on its way to being heard. */
  private sinking = { t: 0, hard: 0 };
  /** Seconds without a wheel on the ground, and the landing that is being felt. */
  private air = 0;
  private lands = { t: 0, air: 0, hard: 0 };
  private pulled = 0;
  private left = 0;
  private next = 0;

  constructor(private readonly random: () => number = Math.random) {}

  /** The car has been put somewhere else. */
  clear(): void {
    this.scrape = this.air = this.pulled = this.left = 0;
    this.sinking.t = this.lands.t = 0;
  }

  step(dt: number, f: Felt): Blow[] {
    const out: Blow[] = [];
    if (dt <= 0) return out;
    const say = (what: BlowKind, hard: number) => {
      if (hard < NOTHING) return;
      // What was just heard hides the same again, less and less.
      const hides = this.last[what] * Math.exp(-this.since[what] / 0.5) * 1.35;
      if (this.since[what] < REST[what] && hard < Math.max(hides, 0.12)) return;
      if (hard < hides) return;
      this.since[what] = 0;
      this.last[what] = hard;
      out.push({ what, hard: clamp(hard) });
    };
    for (const k in this.since) this.since[k as BlowKind] += dt;

    let rub = 0;
    const worst = { tree: 0, metal: 0 };
    for (const h of f.hits) {
      const heard = h.heard ?? h.speed;
      if (h.of !== 'straw') rub = Math.max(rub, h.rub * (h.of === 'metal' ? 1 : 0.7));
      if (h.of === 'straw') this.sink(heard / FULL.snow);
      else if (h.of === 'snow') {
        // Sheet metal on hard snow: it booms and crumples.
        this.sink(heard / FULL.snow);
        worst.metal = Math.max(worst.metal, (heard - 1.5) / FULL.metal);
      }
      else if (h.of === 'metal') worst.metal = Math.max(worst.metal, heard / FULL.metal);
      else worst.tree = Math.max(worst.tree, heard / FULL.tree);
    }
    say('tree', worst.tree);
    say('metal', worst.metal);

    this.sink((f.bank.into - 0.9) / FULL.snow);
    const { sinking } = this;
    if (sinking.t > 0 && (sinking.t -= dt) <= 0) {
      say('snow', sinking.hard);
      sinking.hard = 0;
    }
    const drags = Math.max(smooth(1, 14, rub), 0.45 * smooth(3, 20, f.bank.along));
    this.scrape += (drags - this.scrape) * (1 - Math.exp(-dt / (drags > this.scrape ? 0.03 : 0.16)));

    this.wheels(dt, f, say);
    this.fuel(dt, f, say);
    return out;
  }

  private sink(hard: number): void {
    const { sinking } = this;
    if (hard < NOTHING) return;
    if (sinking.t <= 0) sinking.t = SINKS;
    sinking.hard = Math.max(sinking.hard, hard);
  }

  private wheels(dt: number, f: Felt, say: (what: BlowKind, hard: number) => void): void {
    const { lands } = this;
    const all = f.pressed.reduce((a, b) => a + b, 0) / 4;
    if (all <= 0) {
      this.air += dt;
      return;
    }
    if (this.air > FLIES && f.speed > 2) Object.assign(lands, { t: 0.09, air: this.air, hard: 0 });
    this.air = 0;
    if (lands.t > 0) {
      lands.hard = Math.max(lands.hard, (Math.max(...f.pressed) - 1.6) / 4.5);
      if ((lands.t -= dt) <= 0) say('landing', 0.12 + 0.9 * lands.hard * (0.6 + 0.4 * smooth(0.1, 0.6, lands.air)));
      return;
    }
    if (f.speed > 4 && this.since.landing > 0.4) say('bump', (Math.max(...f.pressed) - 2.8) / 3.6);
  }

  /** Fuel that meets the hot pipe without having burnt: a crack when the foot comes off, now and then a few more, and often none. */
  private fuel(dt: number, f: Felt, say: (what: BlowKind, hard: number) => void): void {
    this.pulled = f.load > 0.5 ? 0.16 : this.pulled - dt;
    if (!f.antilag || f.load > 0.3 || f.rpm < 3300) {
      this.left = 0;
      return;
    }
    if (this.pulled > 0 && this.since.bang > 3 && f.rpm > 4300) {
      this.pulled = 0;
      this.left = this.random() < 0.55 ? 1 + Math.floor(this.random() ** 2 * 3.5) : 0;
      this.next = 0.03;
    }
    if (this.left <= 0 || (this.next -= dt) > 0) return;
    this.left--;
    this.next = 0.09 + 0.26 * this.random();
    this.last.bang = 0;
    say('bang', 0.15 + smooth(3300, 6500, f.rpm) * (0.2 + 0.6 * this.random()));
  }
}
