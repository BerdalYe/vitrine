/**
 * Boxes in a tree that changes as things move. Leaves carry a number of the caller's choice.
 * Stored flat, six numbers per box, so that walking it makes no garbage.
 */
export class BoxTree {
  bounds = new Float64Array(64 * 6);
  private parent = new Int32Array(64);
  private left = new Int32Array(64);
  private right = new Int32Array(64);
  private height = new Int32Array(64);
  private value = new Int32Array(64);
  private root = -1;
  private free = -1;
  private used = 0;
  private readonly stack: number[] = [];

  private take(): number {
    if (this.free >= 0) {
      const n = this.free;
      this.free = this.parent[n]!;
      return n;
    }
    if (this.used === this.parent.length) {
      const grow = <T extends Int32Array | Float64Array>(a: T): T => {
        const b = new (a.constructor as new (n: number) => T)(a.length * 2);
        b.set(a);
        return b;
      };
      this.bounds = grow(this.bounds);
      this.parent = grow(this.parent);
      this.left = grow(this.left);
      this.right = grow(this.right);
      this.height = grow(this.height);
      this.value = grow(this.value);
    }
    return this.used++;
  }

  add(value: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number {
    const n = this.take();
    this.value[n] = value;
    this.left[n] = this.right[n] = -1;
    this.height[n] = 0;
    this.set(n, x0, y0, z0, x1, y1, z1);
    this.insert(n);
    return n;
  }

  remove(n: number): void {
    this.detach(n);
    this.parent[n] = this.free;
    this.free = n;
  }

  move(n: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
    this.detach(n);
    this.set(n, x0, y0, z0, x1, y1, z1);
    this.insert(n);
  }

  holds(n: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): boolean {
    const b = this.bounds;
    const o = n * 6;
    return b[o]! <= x0 && b[o + 1]! <= y0 && b[o + 2]! <= z0 && b[o + 3]! >= x1 && b[o + 4]! >= y1 && b[o + 5]! >= z1;
  }

  touch(a: number, c: number): boolean {
    const b = this.bounds;
    const [i, j] = [a * 6, c * 6];
    return b[i]! <= b[j + 3]! && b[j]! <= b[i + 3]! && b[i + 1]! <= b[j + 4]! && b[j + 1]! <= b[i + 4]! && b[i + 2]! <= b[j + 5]! && b[j + 2]! <= b[i + 5]!;
  }

  /** Calls `visit` with the value of every leaf that touches the box of leaf `n`. */
  near(n: number, visit: (value: number) => void): void {
    const s = this.stack;
    s.length = 0;
    if (this.root >= 0) s.push(this.root);
    while (s.length) {
      const k = s.pop()!;
      if (!this.touch(k, n)) continue;
      if (this.left[k]! < 0) visit(this.value[k]!);
      else s.push(this.left[k]!, this.right[k]!);
    }
  }

  /** Walks leaves along a ray. `visit` returns the distance still worth looking at. */
  ray(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, far: number, visit: (value: number, far: number) => number): void {
    const s: number[] = this.root >= 0 ? [this.root] : [];
    const b = this.bounds;
    const [ix, iy, iz] = [1 / dx, 1 / dy, 1 / dz];
    while (s.length) {
      const k = s.pop()!;
      const o = k * 6;
      const [ax, bx] = [(b[o]! - ox) * ix, (b[o + 3]! - ox) * ix];
      const [ay, by] = [(b[o + 1]! - oy) * iy, (b[o + 4]! - oy) * iy];
      const [az, bz] = [(b[o + 2]! - oz) * iz, (b[o + 5]! - oz) * iz];
      const near = Math.max(Math.min(ax, bx), Math.min(ay, by), Math.min(az, bz), 0);
      if (!(near <= Math.min(Math.max(ax, bx), Math.max(ay, by), Math.max(az, bz), far))) continue;
      if (this.left[k]! < 0) far = visit(this.value[k]!, far);
      else s.push(this.left[k]!, this.right[k]!);
    }
  }

  private set(n: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
    const b = this.bounds;
    const o = n * 6;
    b[o] = x0;
    b[o + 1] = y0;
    b[o + 2] = z0;
    b[o + 3] = x1;
    b[o + 4] = y1;
    b[o + 5] = z1;
  }

  /** Half the surface of the box around two nodes, which stands for how often it would be visited. */
  private cost(p: number, q: number): number {
    const b = this.bounds;
    const [i, j] = [p * 6, q * 6];
    const x = Math.max(b[i + 3]!, b[j + 3]!) - Math.min(b[i]!, b[j]!);
    const y = Math.max(b[i + 4]!, b[j + 4]!) - Math.min(b[i + 1]!, b[j + 1]!);
    const z = Math.max(b[i + 5]!, b[j + 5]!) - Math.min(b[i + 2]!, b[j + 2]!);
    return x * y + y * z + z * x;
  }

  private insert(leaf: number): void {
    if (this.root < 0) {
      this.root = leaf;
      this.parent[leaf] = -1;
      return;
    }
    let k = this.root;
    while (this.left[k]! >= 0) {
      const [l, r] = [this.left[k]!, this.right[k]!];
      const grown = this.cost(k, leaf);
      const pass = 2 * (grown - this.cost(k, k));
      const into = (c: number) => pass + this.cost(c, leaf) - (this.left[c]! < 0 ? 0 : this.cost(c, c));
      const [cl, cr] = [into(l), into(r)];
      if (2 * grown < cl && 2 * grown < cr) break;
      k = cl < cr ? l : r;
    }
    const up = this.parent[k]!;
    const n = this.take();
    this.parent[n] = up;
    this.left[n] = k;
    this.right[n] = leaf;
    this.value[n] = -1;
    this.parent[k] = this.parent[leaf] = n;
    if (up < 0) this.root = n;
    else if (this.left[up] === k) this.left[up] = n;
    else this.right[up] = n;
    this.refit(n);
  }

  private detach(leaf: number): void {
    if (leaf === this.root) {
      this.root = -1;
      return;
    }
    const p = this.parent[leaf]!;
    const up = this.parent[p]!;
    const other = this.left[p] === leaf ? this.right[p]! : this.left[p]!;
    this.parent[other] = up;
    if (up < 0) this.root = other;
    else {
      if (this.left[up] === p) this.left[up] = other;
      else this.right[up] = other;
      this.refit(up);
    }
    this.parent[p] = this.free;
    this.free = p;
  }

  private refit(from: number): void {
    for (let k = from; k >= 0; k = this.parent[k]!) {
      k = this.balance(k);
      this.fit(k);
    }
  }

  private fit(k: number): void {
    const [l, r] = [this.left[k]!, this.right[k]!];
    const b = this.bounds;
    for (let a = 0; a < 3; a++) {
      b[k * 6 + a] = Math.min(b[l * 6 + a]!, b[r * 6 + a]!);
      b[k * 6 + 3 + a] = Math.max(b[l * 6 + 3 + a]!, b[r * 6 + 3 + a]!);
    }
    this.height[k] = 1 + Math.max(this.height[l]!, this.height[r]!);
  }

  /** Lifts the taller side when the two differ by more than one level. Returns the node now in its place. */
  private balance(a: number): number {
    if (this.left[a]! < 0 || this.height[a]! < 2) return a;
    const [l, r] = [this.left[a]!, this.right[a]!];
    const lean = this.height[r]! - this.height[l]!;
    if (Math.abs(lean) < 2) return a;
    const c = lean > 0 ? r : l;
    const [f, g] = [this.left[c]!, this.right[c]!];
    const up = this.parent[a]!;
    this.left[c] = a;
    this.parent[c] = up;
    this.parent[a] = c;
    if (up < 0) this.root = c;
    else if (this.left[up] === a) this.left[up] = c;
    else this.right[up] = c;
    const [tall, short] = this.height[f]! > this.height[g]! ? [f, g] : [g, f];
    this.right[c] = tall;
    if (lean > 0) this.right[a] = short;
    else this.left[a] = short;
    this.parent[short] = a;
    this.fit(a);
    return c;
  }
}
