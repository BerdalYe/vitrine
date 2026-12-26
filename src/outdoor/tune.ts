import { smooth } from '../math/vec';

/** What the same body can have under its skin. */
export interface Tune {
  /** Ratios from first gear up, and the one behind them all. */
  gears: readonly number[];
  final: number;
  redline: number;
  /** Nm at full throttle and full pressure. */
  torque(rpm: number): number;
  /** Share of that without any pressure. */
  lazy: number;
  /** Pressure is full from here on, turns a minute, and builds up so quickly, 1/s. */
  blows: number;
  spool: number;
  /** Pressure that burning petrol in the exhaust keeps up while the foot is off. */
  antilag: number;
  /** Seconds without drive while changing up and down. */
  up: number;
  down: number;
  antilock: boolean;
  /** Springs, dampers and roll bars, as shares of the road car's, and metres of travel above the spring's rest. */
  springs: number;
  dampers: number;
  travel: number;
  /** How hard the couplings hold front wheels, axles and rear wheels together, as shares, and what goes to the front. */
  couplings: readonly [number, number, number];
  front: number;
  /** Share of the bend at which the front wheels follow the way of the car by themselves, for whoever drives without help. */
  caster: number;
}

/** As it left the factory: two litres, five gears. */
export const ROAD: Tune = {
  gears: [3.5, 2.235, 1.62, 1.24, 1.0], final: 4.1, redline: 6700,
  torque: (rpm) => 90 + 225 * smooth(1300, 3300, rpm) - 95 * smooth(4700, 7000, rpm),
  lazy: 0.62, blows: 3400, spool: 4.5, antilag: 0, up: 0.2, down: 0.14, antilock: true,
  springs: 1, dampers: 1, travel: 0.1, couplings: [1, 1, 1], front: 0.34, caster: 0.85,
};

/** Built for rallies: three hundred horses through a restrictor, six short gears without clutch, tight couplings, long travel, no electronics. */
export const RALLY: Tune = {
  gears: [3.75, 2.7, 2.06, 1.62, 1.31, 1.08], final: 4.35, redline: 7200,
  torque: (rpm) => 130 + 340 * smooth(2300, 3900, rpm) - 175 * smooth(4600, 7400, rpm),
  lazy: 0.42, blows: 3900, spool: 3.2, antilag: 0.62, up: 0.07, down: 0.06, antilock: false,
  springs: 1.3, dampers: 1.45, travel: 0.13, couplings: [1.6, 1.5, 1.4], front: 0.42, caster: 0.85,
};

/** What is broken. Nothing, on a sound car. */
export interface Harm {
  /** Radians by which the front wheels point aside with the steering straight, positive to the right. */
  pull: number;
  /** For every wheel (front right, front left, rear right, rear left): how flat its tyre is and how dead its damper, 0..1. */
  flat: [number, number, number, number];
  soft: [number, number, number, number];
  /** Share of the motor's pull that is left; at 0 it has stopped for good. */
  power: number;
}
export const sound = (): Harm => ({ pull: 0, flat: [0, 0, 0, 0], soft: [0, 0, 0, 0], power: 1 });
