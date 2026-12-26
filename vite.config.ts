/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export default defineConfig(({ mode }) => {
  const root = import.meta.dirname;
  const base = {
    // Some tests drive for minutes of game time; on a busy machine that takes longer than the usual five seconds.
    test: { include: ['tests/unit/**/*.test.ts', 'examples/*/tests/**/*.test.ts'], testTimeout: 30_000 }, server: { port: 5199 } };
  if (mode === 'lib') {
    return {
      ...base,
      build: {
        // Open country and objects from three.js come in by doors of their own; who does not use them does not load them.
        lib: { entry: { vitrine: resolve(root, 'src/index.ts'), outdoor: resolve(root, 'src/outdoor/index.ts'), three: resolve(root, 'src/three/index.ts') }, formats: ['es' as const] },
        target: 'es2022',
        rolldownOptions: { external: [/^three($|\/)/] },
      },
    };
  }
  // Every example with a page can be built by its name: npm run build:watch and so on.
  if (existsSync(resolve(root, 'examples', mode, 'index.html'))) {
    return {
      ...base,
      root: resolve(root, 'examples', mode),
      base: './',
      build: {
        outDir: resolve(root, `dist-${mode}`),
        emptyOutDir: true,
        target: 'es2022',
        assetsInlineLimit: 0,
        modulePreload: { polyfill: false },
        // Licences of what is built in stay readable in the file, as they ask.
        rolldownOptions: { input: resolve(root, 'examples', mode, 'index.html'), output: { comments: { legal: true } } },
      },
    };
  }
  return base;
});
