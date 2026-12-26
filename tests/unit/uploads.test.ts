import { beforeAll, describe, expect, it } from 'vitest';
import { sendList, Uniform } from '../../src/core/pass';

/** Stands in for the graphics chip: keeps what it is sent. */
class Chip {
  sent = 0;
  readonly kept = new Map<object, Uint32Array>();
  readonly queue = {
    writeBuffer: (b: object, at: number, d: Float32Array | Uint32Array, from = 0, count = d.length) => {
      this.sent++;
      this.kept.get(b)!.set(new Uint32Array(d.buffer, d.byteOffset + from * 4, count), at / 4);
    },
  };
  createBuffer = ({ size }: { size: number }) => {
    const b = {};
    this.kept.set(b, new Uint32Array(size / 4));
    return b;
  };
}

describe('what is sent to the graphics chip', () => {
  beforeAll(() => {
    Object.assign(globalThis, { GPUBufferUsage: { UNIFORM: 1, COPY_DST: 2 } });
  });
  it('is sent again only where it has changed', () => {
    const chip = new Chip();
    const u = new Uniform(chip as unknown as GPUDevice, 'test', 4);
    const has = () => new Float32Array(chip.kept.get(u.buffer)!.buffer);
    // Nothing but zeros is news, too, the first time.
    u.set([0, 0, 0, 0]);
    expect(chip.sent).toBe(1);
    u.set([1, 2.5, 3, 4]);
    u.set([1, 2.5, 3, 4]);
    expect(chip.sent).toBe(2);
    u.set([1, 2.5, 3, 4], { 3: 7 });
    expect(chip.sent).toBe(3);
    expect(chip.kept.get(u.buffer)![3]).toBe(7);
    u.set([9]);
    expect([...has()].slice(0, 3)).toEqual([9, 2.5, 3]);
    expect(chip.sent).toBe(4);
  });
  it('as a list is always what was asked for, shorter or longer than before', () => {
    const chip = new Chip();
    const b = chip.createBuffer({ size: 32 });
    const send = (...l: number[]) => {
      sendList(chip as unknown as GPUDevice, b as GPUBuffer, Uint32Array.from([...l, ...Array<number>(8 - l.length).fill(99)]), l.length);
      expect([...chip.kept.get(b)!].slice(0, l.length)).toEqual(l);
      return chip.sent;
    };
    expect(send(1, 2, 3)).toBe(1);
    expect(send(1, 2, 3)).toBe(1);
    expect(send(1, 2)).toBe(1);
    expect(send(1, 5)).toBe(2);
    expect(send(1, 5, 3)).toBe(2);
    expect(send(1, 5, 3, 4)).toBe(3);
    expect(send(1, 5, 3, 99)).toBe(4);
  });
});
