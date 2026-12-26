import { describe, expect, it } from 'vitest';
import type { Knock } from '../../src/physics';
import { Camera } from '../../src/scene/camera';
import { schedule } from '../../src/web/knocks';

const camera = new Camera();
const voice = (b: Knock['a']) => b.tag as { name: string; size: number } | null;
const knock = (impulse: number, size = 1, point: [number, number, number] = [0, 0, 0]) =>
  ({ a: { index: 1, tag: { name: 'wood', size } }, b: { index: 2, tag: null }, point, normal: [0, 1, 0], speed: 1, impulse }) as unknown as Knock;
const play = (k: Knock, slow = 1) => schedule(k, { voice, loudest: 100, camera }, slow);

describe('the sound of a knock', () => {
  it('is louder and brighter for a harder hit, up to a limit', () => {
    const [soft, hard, huge] = [2, 60, 5000].map((i) => play(knock(i))!.voices[0]!);
    expect(hard!.gain).toBeGreaterThan(soft!.gain * 3);
    expect(hard!.cut).toBeGreaterThan(soft!.cut * 2);
    expect(huge!.gain).toBeLessThan(0.6);
  });
  it('is lower for a bigger piece and in slow motion', () => {
    const rate = (k: Knock, slow = 1) => play(k, slow)!.voices[0]!.rate;
    expect(rate(knock(50, 2))).toBeLessThan(rate(knock(50, 0.5)) * 0.6);
    expect(rate(knock(50), 0.14)).toBeLessThan(rate(knock(50)) * 0.6);
  });
  it('leaves out what nobody could hear, and things without a voice', () => {
    expect(play(knock(0.001))).toBeNull();
    expect(play({ ...knock(50), a: knock(1).b })).toBeNull();
  });
  it('comes from the side where it happens', () => {
    const { right } = camera.basis();
    const at = (d: number) => play(knock(50, 1, [0, 1, 2].map((i) => camera.target[i]! + right[i]! * d) as [number, number, number]))!.voices[0]!.pan;
    expect(at(3)).toBeGreaterThan(0.2);
    expect(at(-3)).toBeLessThan(-0.2);
  });
});
