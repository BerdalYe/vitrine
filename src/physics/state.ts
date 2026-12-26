/**
 * What the solver reads and writes for every body, side by side in one array of plain numbers. That is several times
 * faster than looking the same numbers up on objects.
 */
export const BODY = 20;
/** Where things sit within a body's stretch: velocity 0..2, spin 3..5. */
export const IM = 6;
/** Inverse inertia in the world: xx, xy, xz, yy, yz, zz. */
export const INERTIA = 7;
/** How far it has moved and turned since the step began. */
export const MOVED = 13;

export class State {
  s = new Float64Array(BODY * 64);
  private used = 0;
  private readonly spare: number[] = [];

  /** A free stretch, or null when the array has to grow first. */
  take(): number | null {
    const o = this.spare.pop() ?? (this.used + BODY <= this.s.length ? (this.used += BODY) - BODY : null);
    if (o !== null) this.s.fill(0, o, o + BODY);
    return o;
  }
  grow(): Float64Array {
    const s = new Float64Array(this.s.length * 2);
    s.set(this.s);
    return (this.s = s);
  }
  free(o: number): void {
    this.s.fill(0, o, o + BODY);
    this.spare.push(o);
  }
}
