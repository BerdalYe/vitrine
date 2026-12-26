import { packFeatures } from './pack';

/** Thrown when this browser or device cannot run WebGPU. Callers show the still image instead. */
export class UnsupportedError extends Error {
  override name = 'UnsupportedError';
}

export interface GPU {
  device: GPUDevice;
  canvas: HTMLCanvasElement;
  context: GPUCanvasContext;
  format: GPUTextureFormat;
  /** Resolves when the device is lost for a reason other than our own `destroy()`. */
  lost: Promise<string>;
  /** Validation and out-of-memory messages seen so far; tests assert this stays empty. */
  errors: string[];
}

export async function createGPU(canvas: HTMLCanvasElement): Promise<GPU> {
  const api = (navigator as Navigator & { gpu?: GPU_ }).gpu;
  if (!api) throw new UnsupportedError('This browser does not support WebGPU');
  const adapter = await api.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new UnsupportedError('No WebGPU adapter is available');

  let device: GPUDevice;
  try {
    device = await adapter.requestDevice({
      requiredFeatures: packFeatures(adapter.features),
      requiredLimits: {
        maxBufferSize: Math.min(adapter.limits.maxBufferSize, 1 << 30),
        maxStorageBufferBindingSize: Math.min(adapter.limits.maxStorageBufferBindingSize, 1 << 30),
      },
    });
  } catch (e) {
    throw new UnsupportedError(`Could not open a WebGPU device: ${(e as Error).message}`);
  }

  const context = canvas.getContext('webgpu') as GPUCanvasContext | null;
  if (!context) throw new UnsupportedError('The canvas has no WebGPU context');
  const format = api.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });

  const errors: string[] = [];
  device.addEventListener('uncapturederror', (e) => {
    errors.push(e.error.message);
    if (errors.length < 20) console.error('[vitrine] WebGPU:', e.error.message);
  });
  const lost = new Promise<string>((resolve) => {
    void device.lost.then((info) => {
      if (info.reason !== 'destroyed') resolve(info.message);
    });
  });
  return { device, canvas, context, format, lost, errors };
}

type GPU_ = globalThis.GPU;
