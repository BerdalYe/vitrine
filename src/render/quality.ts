/** What each quality level spends, pass by pass. */
export interface Quality {
  /** Largest device-pixel-ratio the output uses. */
  maxPixelRatio: number;
  /** Most output pixels, whatever the screen. */
  maxPixels: number;
  /** Internal resolution as a share of the output, at the top of the governor's range. */
  scale: number;
  /** Internal resolution floor. */
  minScale: number;
  shadowSize: number;
  shadowSamples: number;
  aoSteps: number;
  /** Reflection buffer resolution as a share of internal resolution; 0 uses bounce light only. */
  reflections: number;
  /** Rays per probe per update, and the share of probes refreshed each frame. */
  probeRays: number;
  probeShare: number;
  /** Haze grid width; height and depth follow. */
  fog: number;
  /** Times light may bounce inside glass. */
  glassBounces: number;
  /** Light paths traced through glass per frame for caustics, in rows of 32,768. */
  photonRows: number;
  /** Depth-of-field samples per pixel; 0 turns it off. */
  bokeh: number;
  particles: number;
  fluid: number;
  /** Path-traced samples per pixel gathered while the view is still; 0 disables refinement. */
  refine: number;
}

export type Level = 'low' | 'medium' | 'high' | 'ultra';
export const LEVELS: Level[] = ['low', 'medium', 'high', 'ultra'];

export const QUALITY: Record<Level, Quality> = {
  low: {
    maxPixelRatio: 1.5, maxPixels: 1.1e6, scale: 0.67, minScale: 0.45, shadowSize: 1024, shadowSamples: 6, aoSteps: 3,
    reflections: 0.5, probeRays: 32, probeShare: 0.125, fog: 64, glassBounces: 3, photonRows: 1, bokeh: 16,
    particles: 130_000, fluid: 32, refine: 48,
  },
  medium: {
    maxPixelRatio: 1.5, maxPixels: 2.1e6, scale: 0.75, minScale: 0.5, shadowSize: 1536, shadowSamples: 8, aoSteps: 4,
    reflections: 0.5, probeRays: 48, probeShare: 0.25, fog: 96, glassBounces: 4, photonRows: 2, bokeh: 24,
    particles: 260_000, fluid: 40, refine: 128,
  },
  high: {
    maxPixelRatio: 2, maxPixels: 4.2e6, scale: 0.85, minScale: 0.5, shadowSize: 2048, shadowSamples: 12, aoSteps: 5,
    reflections: 0.5, probeRays: 64, probeShare: 0.5, fog: 128, glassBounces: 6, photonRows: 4, bokeh: 36,
    particles: 600_000, fluid: 56, refine: 256,
  },
  ultra: {
    maxPixelRatio: 2, maxPixels: 8.4e6, scale: 1, minScale: 0.6, shadowSize: 3072, shadowSamples: 16, aoSteps: 6,
    reflections: 0.75, probeRays: 96, probeShare: 1, fog: 160, glassBounces: 8, photonRows: 6, bokeh: 48,
    particles: 1_000_000, fluid: 72, refine: 512,
  },
};
