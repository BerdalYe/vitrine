import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { createServer } from 'vite';

/** Playwright is a machine-level tool here, not a dependency of the project. */
function playwright() {
  const require = createRequire(import.meta.url);
  try {
    return require('playwright');
  } catch {
    return require(`${execSync('npm root -g').toString().trim()}/playwright`);
  }
}

/** Serves the repo and opens Chromium with a software WebGPU adapter. */
export async function open() {
  const server = await createServer({ logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } });
  await server.listen();
  const base = `http://127.0.0.1:${server.httpServer.address().port}`;
  const browser = await playwright().chromium.launch({
    dumpio: Boolean(process.env.GPU_LOG),
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=vulkan', '--ignore-gpu-blocklist', '--disable-gpu-watchdog', ...(process.env.GPU_LOG ? ['--enable-logging=stderr'] : [])],
  });
  return { base, browser, close: async () => { await browser.close(); await server.close(); } };
}

export function listen(page, problems) {
  page.on('console', (m) => {
    if (m.location().url.includes('/stills/')) return;   // these pictures are made by this tool
    if (m.type() === 'error' || (m.type() === 'warning' && /WebGPU|WGSL|GPU/i.test(m.text()))) problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
}
