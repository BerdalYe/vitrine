import type { Knock } from '../physics/world';
import type { Camera } from '../scene/camera';
import { v3 } from '../math/vec';

/** How a thing rings when struck: its tones in hertz for a piece 10 cm across, how loud, and how long each lasts. */
interface Voice {
  tones: [ratio: number, loudness: number, seconds: number][];
  pitch: number;
  /** Share of dull click at the very start. */
  click: number;
}
const VOICES: Record<string, Voice> = {
  // Beech clacks: a few tones that are gone within a few hundredths of a second.
  wood: { pitch: 760, click: 0.5, tones: [[1, 1, 0.032], [2.68, 0.6, 0.018], [4.7, 0.32, 0.011], [7.1, 0.16, 0.007]] },
  steel: { pitch: 2900, click: 0.25, tones: [[1, 0.8, 0.05], [1.62, 0.6, 0.07], [2.71, 0.5, 0.045], [4.13, 0.3, 0.03]] },
  brass: { pitch: 2100, click: 0.25, tones: [[1, 0.9, 0.07], [1.7, 0.6, 0.06], [2.6, 0.4, 0.04], [3.9, 0.2, 0.025]] },
  glass: { pitch: 2500, click: 0.3, tones: [[1, 0.9, 0.03], [1.83, 0.6, 0.022], [2.92, 0.35, 0.014]] },
  table: { pitch: 210, click: 0.75, tones: [[1, 1, 0.05], [2.3, 0.5, 0.03], [3.6, 0.3, 0.016]] },
};
export type VoiceName = keyof typeof VOICES & string;

export interface KnocksOptions {
  /** Which voice a body has, and how big it is in units of the scene. Nothing for silent things. */
  voice: (b: Knock['a']) => { name: string; size: number } | null;
  /** Impulse, in the scene's own units, of a knock as loud as they get. */
  loudest: number;
  camera: Camera;
  /** How many scene units ten centimetres are. */
  unit?: number;
}

/**
 * The sound of things knocking together, made from the knocks themselves: harder hits are louder and brighter,
 * bigger pieces sound lower, and every material rings in its own way. No recordings.
 */
export class Knocks {
  private context: AudioContext | null = null;
  private out: GainNode | null = null;
  private readonly made = new Map<string, AudioBuffer>();
  private playing = 0;
  private readonly recent = new Map<string, number>();

  constructor(private readonly o: KnocksOptions) {}

  get on(): boolean {
    return this.context?.state === 'running' && (this.out?.gain.value ?? 0) > 0;
  }

  /** Must be called from a click or tap, as browsers only allow sound after one. */
  async turn(on: boolean): Promise<void> {
    if (!on) {
      await this.context?.suspend();
      return;
    }
    if (!this.context) {
      const c = new AudioContext({ latencyHint: 'interactive' });
      this.context = c;
      this.out = connect(c, c.destination);
    }
    await this.context.resume();
  }

  /** Plays one knock. `slow` below 1 stretches it, as in slow motion. */
  play(k: Knock, slow = 1): void {
    const c = this.context;
    if (!c || c.state !== 'running' || !this.out) return;
    const list = schedule(k, this.o, slow);
    if (!list) return;
    const now = c.currentTime;
    // A pile coming down makes more knocks than anyone can hear apart.
    if (this.playing > 28) return;
    const last = this.recent.get(list.key) ?? 0;
    if (now - last < 0.02) return;
    this.recent.set(list.key, now);
    for (const v of list.voices) {
      let buffer = this.made.get(v.name);
      if (!buffer) this.made.set(v.name, (buffer = tone(c, v.name)));
      strike(c, this.out, buffer, v, now, () => this.playing--);
      this.playing++;
    }
  }

  destroy(): void {
    void this.context?.close();
    this.context = null;
  }
}

interface Strike { name: string; rate: number; gain: number; cut: number; pan: number }

/** What a knock sounds like, before any of it is played. */
export function schedule(k: Knock, o: KnocksOptions, slow = 1): { key: string; voices: Strike[] } | null {
  const force = Math.min(1, Math.abs(k.impulse) / o.loudest);
  // Loudness grows with the square root: the ear spreads quiet things out.
  const loud = Math.min(1, force ** 0.55);
  if (loud < 0.012) return null;
  const { right } = o.camera.basis();
  const pan = Math.max(-0.8, Math.min(0.8, v3.dot(v3.sub(k.point, o.camera.target), right) * 0.12));
  const voices: Strike[] = [];
  for (const b of [k.a, k.b]) {
    const v = o.voice(b);
    if (!v || !VOICES[v.name]) continue;
    const rate = Math.max(0.25, Math.min(3.2, ((o.unit ?? 1) / v.size) ** 0.62)) * (0.94 + Math.random() * 0.12);
    voices.push({ name: v.name, rate: rate * Math.max(0.35, slow ** 0.5), gain: loud * (v.name === 'table' ? 0.5 : 0.42), cut: 900 + 15000 * loud ** 0.8, pan });
  }
  return voices.length ? { key: `${k.a.index}:${k.b.index}`, voices } : null;
}

/** A master volume with a limiter behind it, so that a collapse is loud but never tears. */
export function connect(c: BaseAudioContext, to: AudioNode): GainNode {
  const gain = c.createGain();
  gain.gain.value = 0.62;
  const limit = c.createDynamicsCompressor();
  limit.threshold.value = -14;
  limit.ratio.value = 12;
  limit.attack.value = 0.002;
  limit.release.value = 0.12;
  // A knock is over before a limiter has noticed it, so its very peak is rounded off as well.
  const round = c.createWaveShaper();
  round.curve = Float32Array.from({ length: 1025 }, (_, i) => ceiling((i / 512 - 1) * REACH));
  const fit = c.createGain();
  fit.gain.value = 1 / REACH;
  gain.connect(limit).connect(fit).connect(round).connect(to);
  return gain;
}
/** How far above full loudness the rounding still has shape. */
const REACH = 4;
/** Leaves quiet sound as it is and bends loud sound towards 0.95. */
const ceiling = (x: number) => (Math.abs(x) < 0.5 ? x : Math.sign(x) * (0.5 + 0.45 * Math.tanh((Math.abs(x) - 0.5) / 0.45)));

/** One struck thing, half a second long at most. */
export function tone(c: BaseAudioContext, name: string): AudioBuffer {
  const v = VOICES[name]!;
  const longest = Math.max(...v.tones.map((t) => t[2]));
  const n = Math.ceil(c.sampleRate * Math.min(0.6, longest * 9));
  const buffer = c.createBuffer(1, n, c.sampleRate);
  const d = buffer.getChannelData(0);
  let noise = 0;
  for (let i = 0; i < n; i++) {
    const t = i / c.sampleRate;
    let s = 0;
    for (const [ratio, loud, last] of v.tones) s += loud * Math.exp(-t / last) * Math.sin(2 * Math.PI * v.pitch * ratio * t + ratio);
    noise = noise * 0.6 + (Math.random() * 2 - 1) * 0.4;
    s += v.click * noise * Math.exp(-t / 0.0022) * 2;
    // The first half millisecond swells, as two surfaces take a moment to press together.
    d[i] = s * Math.min(1, t / 0.0004);
  }
  let peak = 0;
  for (const x of d) peak = Math.max(peak, Math.abs(x));
  for (let i = 0; i < n; i++) d[i]! /= peak || 1;
  return buffer;
}

export function strike(c: BaseAudioContext, to: AudioNode, buffer: AudioBuffer, v: Strike, at: number, done: () => void = () => {}): void {
  const source = c.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = v.rate;
  const gain = c.createGain();
  gain.gain.value = v.gain;
  const cut = c.createBiquadFilter();
  cut.type = 'lowpass';
  cut.frequency.value = Math.min(v.cut, c.sampleRate * 0.45);
  const pan = c.createStereoPanner();
  pan.pan.value = v.pan;
  source.connect(cut).connect(gain).connect(pan).connect(to);
  source.onended = () => {
    pan.disconnect();
    done();
  };
  source.start(at);
}
