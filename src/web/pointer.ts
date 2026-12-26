import { v3, type Vec3 } from '../math/vec';
import type { Camera } from '../scene/camera';

/**
 * Pointer and touch position, without ever getting in the way of scrolling: every listener is passive,
 * and touches keep reporting while the page scrolls under them.
 */
export class Pointer {
  /** -1..1 across the view, y up. */
  x = 0;
  y = 0;
  /** True while a mouse hovers or a finger is down. */
  present = false;
  private last: Vec3 | null = null;
  private readonly stop = new AbortController();

  constructor(private readonly target: HTMLElement) {
    const o = { passive: true, signal: this.stop.signal } as const;
    const set = (x: number, y: number) => {
      const r = this.target.getBoundingClientRect();
      this.x = ((x - r.left) / Math.max(1, r.width)) * 2 - 1;
      this.y = 1 - ((y - r.top) / Math.max(1, r.height)) * 2;
      this.present = true;
    };
    const touch = (e: TouchEvent) => e.touches[0] && set(e.touches[0].clientX, e.touches[0].clientY);
    const leave = () => {
      this.present = false;
      this.last = null;
    };
    addEventListener('pointermove', (e) => e.pointerType !== 'touch' && set(e.clientX, e.clientY), o);
    addEventListener('touchstart', (e) => { this.last = null; touch(e); }, o);
    addEventListener('touchmove', touch, o);
    addEventListener('touchend', leave, o);
    addEventListener('touchcancel', leave, o);
    document.documentElement.addEventListener('pointerleave', leave, o);
    addEventListener('blur', leave, { signal: this.stop.signal });
  }

  /** Path the pointer swept this frame across a plane facing the camera through `through`. */
  sweep(camera: Camera, aspect: number, through: Vec3, dt: number): { from: Vec3; to: Vec3; velocity: Vec3 } | null {
    if (!this.present || dt <= 0) return null;
    const { right, up, forward } = camera.basis();
    const [tx, ty] = camera.tan(aspect);
    const d = v3.add(
      forward,
      v3.add(v3.scale(right, (this.x - camera.shift[0]) * tx), v3.scale(up, (this.y - camera.shift[1]) * ty)),
    );
    const depth = v3.dot(v3.sub(through, camera.position), forward);
    if (depth <= 0) return null;
    const to = v3.mad(camera.position, d, depth);
    const from = this.last ?? to;
    this.last = to;
    const v = v3.scale(v3.sub(to, from), 1 / dt);
    const speed = v3.len(v);
    return { from, to, velocity: speed > 6 ? v3.scale(v, 6 / speed) : v };
  }

  destroy(): void {
    this.stop.abort();
  }
}
