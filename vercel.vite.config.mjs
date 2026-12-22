// Bundles src/vercel-entry.ts (and @penny/core, which ships TypeScript) into one ESM file for Vercel (D25).
// Run through the web app's Vite, so merchants gains no dependency: see vercel-build.mjs.
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

export default {
  root,
  logLevel: 'warn',
  oxc: { jsx: { runtime: 'automatic', importSource: 'hono/jsx' } },
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: 'src/vercel-entry.ts',
    outDir: '.vercel/output/functions/api.func/api',
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    rollupOptions: { output: { format: 'esm', entryFileNames: 'index.mjs', codeSplitting: false } },
  },
};
