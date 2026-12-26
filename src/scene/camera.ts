import { mat4, type Mat4 } from '../math/mat';
import { v3, type Vec3 } from '../math/vec';

export class Camera {
  position: Vec3 = [0, 1, 4];
  target: Vec3 = [0, 1, 0];
  up: Vec3 = [0, 1, 0];
  /** Focal length in mm on a 36 mm wide sensor. */
  focalLength = 40;
  /** Aperture as an f-number. Lower means shallower focus. 0 turns depth of field off. */
  fStop = 4;
  /** Metres. When undefined the target is in focus. */
  focusDistance: number | undefined = undefined;
  near = 0.05;
  /** Moves the picture in the frame without changing perspective, like a shift lens. NDC units. */
  shift: [number, number] = [0, 0];
  /** Exposure compensation in stops. */
  exposure = 0;
  /** Below this width/height ratio the lens widens so the subject keeps fitting. */
  minAspect = 1;

  basis(): { right: Vec3; up: Vec3; forward: Vec3 } {
    const forward = v3.norm(v3.sub(this.target, this.position));
    let right = v3.cross(forward, this.up);
    if (v3.len(right) < 1e-6) right = v3.cross(forward, [0, 0, 1]);
    right = v3.norm(right);
    return { right, up: v3.cross(right, forward), forward };
  }

  /** Half-extent of the view at unit distance. */
  tan(aspect: number): [number, number] {
    const x = 18 / this.focalLength;
    const y = x / Math.max(aspect, this.minAspect);
    return [y * aspect, y];
  }

  /** Lens opening radius in metres, exaggerated by `filmScale` relative to a real 36 mm sensor. */
  apertureRadius(filmScale = 1): number {
    return this.fStop > 0 ? (this.focalLength / 1000 / this.fStop / 2) * filmScale : 0;
  }

  focus(): number {
    return this.focusDistance ?? v3.dist(this.position, this.target);
  }

  viewProj(aspect: number, jitter: [number, number] = [0, 0]): Mat4 {
    const [tx, ty] = this.tan(aspect);
    return mat4.mul(
      mat4.perspectiveReverseZ(tx, ty, this.near, this.shift[0] + jitter[0], this.shift[1] + jitter[1]),
      mat4.lookAt(this.position, this.target, this.up),
    );
  }
}
