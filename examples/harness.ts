import type { Drawable, Engine } from '../src';

/** What the picture tools need. Engines without still refinement leave out `beginStill`. */
type Photographed = Drawable & { refine: boolean; readonly samples: number } & Partial<Pick<Engine, 'beginStill'>>;

export interface CaptureOptions {
  /** Real-time frames to run before the picture is taken. */
  frames?: number;
  /** Gather this many path-traced samples and show only them. */
  refine?: number;
  dt?: number;
  /** Stop after this many seconds and return whatever has been drawn. */
  budget?: number;
}

/** Lets tools drive an example frame by frame and read back the picture. */
export function exposeCapture(engine: Photographed, step: (dt: number) => void, seek: (p: number) => void = () => {}): void {
  const settle = () => engine.gpu.device.queue.onSubmittedWorkDone();
  (window as unknown as Record<string, unknown>)['vitrine'] = {
    engine,
    seek,
    errors: engine.gpu.errors,
    async capture(o: CaptureOptions = {}): Promise<{ png: string; frames: number; samples: number; msPerFrame: number }> {
      const dt = o.dt ?? 1 / 60;
      const start = performance.now();
      const spent = () => (performance.now() - start) / 1000;
      const budget = o.budget ?? Infinity;
      let frames = 0;
      let msPerFrame = 0;
      engine.refine = false;
      while (frames < (o.frames ?? 24) && spent() < (o.refine ? budget * 0.4 : budget)) {
        const t = performance.now();
        step(dt);
        await settle();
        msPerFrame = performance.now() - t;
        frames++;
      }
      if (o.refine && engine.beginStill) {
        engine.setTraceBudget(1e6);
        step(0);
        engine.beginStill(o.refine);
        while (engine.samples < o.refine && spent() < budget) {
          step(0);
          await settle();
        }
      }
      step(0);
      const blob = await new Promise<Blob | null>((r) => engine.gpu.canvas.toBlob(r));
      const bytes = new Uint8Array(await blob!.arrayBuffer());
      let s = '';
      for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return { png: btoa(s), frames, samples: engine.samples, msPerFrame: Math.round(msPerFrame) };
    },
  };
}

export const query = new URLSearchParams(location.search);
export const capturing = query.has('capture');
