import { v3, type Vec3 } from '../math/vec';
import type { Body } from '../physics/body';
import type { Grab } from '../physics/joint';
import type { Hit, World } from '../physics/world';
import type { Camera } from '../scene/camera';

export interface HandOptions {
  /** Which bodies may be picked up. Everything that moves by default. */
  wants?: (b: Body) => boolean;
  /** How hard the hand pulls, in weights of the thing it holds. */
  strength?: number;
  /** Nothing is dragged further than this from the camera. */
  far?: number;
  /** Height of a table. Pointing below what is held then brings it nearer over the table, as a hand would. */
  table?: number;
  /** Keeps the target within the scene. */
  within?: (p: Vec3) => Vec3;
}

/** Picks bodies up at the spot under the pointer, drags them along and throws them when let go. */
export class Hand {
  /** What is being held. */
  body: Body | null = null;
  private grab: Grab | null = null;
  /** The plane the pointer moves things in: through the spot that was taken, facing the camera. */
  private normal: Vec3 = [0, 0, 1];
  private through: Vec3 = [0, 0, 0];

  constructor(private readonly world: World, private readonly camera: Camera, private readonly o: HandOptions = {}) {}

  /** Direction from the camera through a point of the picture, both -1..1 with y up. */
  aim(x: number, y: number, aspect: number): Vec3 {
    const { right, up, forward } = this.camera.basis();
    const [tx, ty] = this.camera.tan(aspect);
    const [sx, sy] = this.camera.shift;
    return v3.norm(v3.add(forward, v3.add(v3.scale(right, (x - sx) * tx), v3.scale(up, (y - sy) * ty))));
  }

  private find(x: number, y: number, aspect: number): Hit | null {
    const hit = this.world.ray(this.camera.position, this.aim(x, y, aspect), this.o.far);
    return hit && !hit.body.fixed && (this.o.wants?.(hit.body) ?? true) ? hit : null;
  }
  /** What lies under the pointer, if it may be picked up. */
  over(x: number, y: number, aspect: number): Body | null {
    return this.find(x, y, aspect)?.body ?? null;
  }

  /**
   * Takes what is under the pointer. Returns false when there is nothing to take. `thick` is how wide a fingertip
   * is, as a share of half the picture's height: when it misses, the nearest thing it covers is taken.
   */
  take(x: number, y: number, aspect: number, thick = 0): boolean {
    this.drop();
    let hit = this.find(x, y, aspect);
    for (let r = 1; !hit && thick && r <= 3; r++)
      for (let i = 0; !hit && i < 8; i++) hit = this.find(x + (Math.cos((i * Math.PI) / 4) * thick * r) / 3 / aspect, y + (Math.sin((i * Math.PI) / 4) * thick * r) / 3, aspect);
    if (!hit) return false;
    this.body = hit.body;
    this.through = hit.point;
    this.normal = this.camera.basis().forward;
    this.grab = this.world.grab(hit.body, hit.point, this.o.strength ? { strength: this.o.strength } : {});
    hit.body.wake();
    return true;
  }

  /** Follows the pointer. Call on every frame while holding, also when the pointer rests. */
  move(x: number, y: number, aspect: number): void {
    if (!this.grab || !this.body) return;
    const d = this.aim(x, y, aspect);
    const facing = v3.dot(d, this.normal);
    if (facing < 0.05) return;
    const t = v3.dot(v3.sub(this.through, this.camera.position), this.normal) / facing;
    let p = v3.mad(this.camera.position, d, Math.min(t, this.o.far ?? Infinity));
    const { table } = this.o;
    if (table !== undefined && p[1] < table && d[1] < -1e-3) p = v3.mad(this.camera.position, d, (table - this.camera.position[1]) / d[1]);
    this.grab.target = this.o.within?.(p) ?? p;
    this.body.wake();
  }

  /** Brings what is held nearer or pushes it away, by this much along the view. */
  reach(by: number): void {
    this.through = v3.mad(this.through, this.normal, by);
  }

  /** Lets go. Whatever speed the thing has, it keeps. */
  drop(): void {
    if (this.grab) this.world.release(this.grab);
    this.grab = null;
    this.body = null;
  }
}
