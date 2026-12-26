import type { Mat4 } from '../math/mat';
import { v3, type Vec3 } from '../math/vec';
import type { Camera } from '../scene/camera';

export interface Wall {
  /** Any point on it. */
  point: Vec3;
  /** Direction text runs in, and the direction down the page. Unit length, at right angles. */
  right: Vec3;
  down: Vec3;
}

/**
 * Fixes real page text to a surface in the scene, like lettering on a gallery wall.
 *
 * CSS decides where the text sits while the camera is at its resting pose. From there on it keeps its
 * place on the wall as the camera moves. It stays ordinary selectable, searchable text.
 */
export class WallText {
  private origin: Vec3 = [0, 0, 0];
  private metresPerPixel = 0;

  constructor(
    readonly element: HTMLElement,
    private readonly wall: Wall,
  ) {
    element.style.transformOrigin = '0 0';
  }

  /** Call when the size of the view or the text changes. `rest` is the camera at the resting pose. */
  place(rest: Camera, width: number, height: number): void {
    const e = this.element;
    const { right, up, forward } = rest.basis();
    const [tx, ty] = rest.tan(width / height);
    const n = v3.cross(this.wall.right, this.wall.down);
    const onWall = (x: number, y: number): Vec3 | null => {
      const nx = (x / width) * 2 - 1 - rest.shift[0];
      const ny = 1 - (y / height) * 2 - rest.shift[1];
      const d = v3.add(forward, v3.add(v3.scale(right, nx * tx), v3.scale(up, ny * ty)));
      const t = v3.dot(v3.sub(this.wall.point, rest.position), n) / v3.dot(d, n);
      return t > 0 && Number.isFinite(t) ? v3.mad(rest.position, d, t) : null;
    };
    const a = onWall(e.offsetLeft, e.offsetTop);
    this.metresPerPixel = 0;
    if (!a) return;
    this.origin = a;
    const depth = v3.dot(v3.sub(a, rest.position), forward);
    this.metresPerPixel = (depth * 2 * tx) / width;
  }

  update(viewProj: Mat4, width: number, height: number, opacity: number): void {
    const s = this.element.style;
    const m = this.metresPerPixel > 0 ? wallMatrix(viewProj, this.origin, this.wall, this.metresPerPixel, width, height) : null;
    s.opacity = m ? opacity.toFixed(3) : '0';
    if (!m || opacity <= 0) return;
    // The element already sits at its CSS position, so undo that offset first.
    s.transform = `translate(${-this.element.offsetLeft}px, ${-this.element.offsetTop}px) matrix3d(${m.map((v) => +v.toFixed(7)).join()})`;
  }

  release(): void {
    this.element.style.transform = '';
    this.element.style.opacity = '';
  }
}

/** CSS matrix that takes text pixels to screen pixels by way of the wall, or null when it is behind the camera. */
export function wallMatrix(vp: Mat4, origin: Vec3, wall: Wall, scale: number, width: number, height: number): number[] | null {
  const project = (v: Vec3, w: number) => {
    const r = [0, 1, 3].map((row) => vp[row]! * v[0] + vp[4 + row]! * v[1] + vp[8 + row]! * v[2] + vp[12 + row]! * w);
    const [x, y, q] = r as [number, number, number];
    return [((x + q) / 2) * width, ((q - y) / 2) * height, q] as const;
  };
  const a = project(v3.scale(wall.right, scale), 0);
  const b = project(v3.scale(wall.down, scale), 0);
  const t = project(origin, 1);
  if (t[2] <= 1e-4) return null;
  const k = 1 / t[2];
  return [a[0] * k, a[1] * k, 0, a[2] * k, b[0] * k, b[1] * k, 0, b[2] * k, 0, 0, 1, 0, t[0] * k, t[1] * k, 0, 1];
}
