import { quat, track, type Camera, type Quat, type Vec3 } from '../../src';
import { BALANCE } from './parts';
import type { State, Watch } from './watch';

/** Progress 0 to 5: the watch, opened, the train, the balance, closed again, the end. */
interface Pose {
  /** How the watch is held, radians. */
  yaw: number;
  pitch: number;
  roll: number;
  /** Point of the watch that the camera looks at, in the watch's own space. */
  focus: Vec3;
  distance: number;
  lens: number;
  shift: [number, number];
  fStop: number;
  exposure: number;
}
const pose = (yaw: number, pitch: number, roll: number, focus: Vec3, distance: number, lens: number, shift: [number, number], fStop: number, exposure: number): Pose =>
  ({ yaw, pitch, roll, focus, distance, lens, shift, fStop, exposure });
const BACK = Math.PI;

/** Watch on the right, words on the left. */
const wide: Pose[] = [
  pose(-0.42, -0.2, 0.1, [0, 0, 0], 5.6, 52, [0.36, 0], 1.6, 0.1),
  pose(-0.84, -0.42, 0.04, [0, -0.06, 0], 8.9, 50, [0.22, -0.03], 4, 0.4),
  pose(BACK + 0.56, -0.4, BACK - 0.25, [0.14, -0.05, 0.02], 2.5, 58, [0.36, 0.05], 1.6, 0.45),
  pose(BACK + 0.42, -0.4, 0.5, [BALANCE[0], -0.06, BALANCE[1]], 1.7, 60, [0.34, 0], 1.3, 0.3),
  pose(2 * BACK + 0.6, -0.62, -0.25, [0, 0.1, 0], 4.3, 58, [0.42, 0], 1.4, 0.15),
  pose(2 * BACK + 0.3, -0.5, -0.1, [0, 0.1, 0], 6.4, 52, [0, 0], 2, 0.1),
];
/** Watch below, words above. */
const tall: Pose[] = [
  pose(-0.3, -0.22, 0.1, [0, 0, 0], 7.6, 50, [0, -0.26], 1.6, 0.1),
  pose(-0.55, -1.02, 0.12, [0, -0.02, 0], 10.4, 50, [0, -0.26], 4, 0.2),
  pose(BACK + 0.5, -0.4, BACK - 0.25, [0.12, -0.05, 0.02], 3.3, 58, [0, -0.28], 1.6, 0.45),
  pose(BACK + 0.35, -0.4, 0.5, [BALANCE[0], -0.06, BALANCE[1]], 2.2, 60, [0, -0.28], 1.3, 0.3),
  pose(2 * BACK + 0.4, -0.62, -0.25, [0, 0.1, 0], 7.3, 54, [0, -0.27], 1.4, 0.15),
  pose(2 * BACK + 0.3, -0.5, -0.1, [0, 0.1, 0], 8.4, 50, [0, 0], 2, 0.1),
];
const along = (poses: Pose[]) => {
  const t = <K extends keyof Pose>(k: K) => track(poses.map((q, i) => [i, q[k]] as const) as unknown as [number, number][]) as unknown as (p: number) => Pose[K];
  return { yaw: t('yaw'), pitch: t('pitch'), roll: t('roll'), focus: t('focus'), distance: t('distance'), lens: t('lens'), shift: t('shift'), fStop: t('fStop'), exposure: t('exposure') };
};
const paths = { wide: along(wide), tall: along(tall) };
const open = track([[0.12, 0], [0.92, 1], [1.12, 1], [1.8, 0]]);
const bare = track([[0.04, 0], [0.62, 1], [3.45, 1], [3.96, 0]]);
const lift = track([[1.1, 0], [1.75, 1], [3.15, 1], [3.75, 0]]);

export const stateAt = (p: number): State => ({ open: open(p), lift: lift(p), bare: bare(p) });
export const isTall = (aspect: number): boolean => aspect < 1;

/** Holds the watch and points the camera for one moment. `held` is how far the visitor has turned it, `sway` leans the view. */
export function aim(watch: Watch, camera: Camera, p: number, aspect: number, held: readonly [number, number] = [0, 0], sway: readonly [number, number] = [0, 0]): void {
  const path = paths[isTall(aspect) ? 'tall' : 'wide'];
  const x: Vec3 = [1, 0, 0];
  const y: Vec3 = [0, 1, 0];
  const turn: Quat = quat.mul(quat.mul(quat.axisAngle(y, path.yaw(p) + held[0]), quat.axisAngle(x, path.pitch(p) + held[1])), quat.axisAngle([0, 0, 1], path.roll(p)));
  watch.apply(stateAt(p), turn);
  const to = watch.toWorld(path.focus(p));
  const d = path.distance(p);
  camera.target = to;
  camera.position = [to[0] + sway[0] * 0.05 * d, to[1] + sway[1] * 0.04 * d, to[2] + d];
  camera.focalLength = path.lens(p) * Math.min(1, 1.65 / aspect) ** 0.8;
  camera.shift = [...path.shift(p)] as [number, number];
  camera.fStop = path.fStop(p);
  camera.exposure = path.exposure(p);
  camera.focusDistance = d;
}
