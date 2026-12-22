// Vercel build for the merchants server (D25, R9.10): bundle with Vite, then write the Build Output API files.
// The content files are copied next to the bundle, where the routes' `../content/` URLs now point.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = `${here}.vercel/output`;
const func = `${out}/functions/api.func`;
rmSync(out, { recursive: true, force: true });
execFileSync('pnpm', ['exec', 'vite', 'build', '--config', `${here}vercel.vite.config.mjs`], {
  cwd: `${here}../web`,
  stdio: 'inherit',
});
cpSync(`${here}src/content`, `${func}/content`, {
  recursive: true,
  filter: (p) => !p.endsWith('.ts'),
});
writeFileSync(`${func}/package.json`, JSON.stringify({ type: 'module' }));
writeFileSync(
  `${func}/.vc-config.json`,
  JSON.stringify({
    runtime: 'nodejs22.x',
    handler: 'api/index.mjs',
    launcherType: 'Nodejs',
    maxDuration: 60,
  }),
);
mkdirSync(out, { recursive: true });
writeFileSync(
  `${out}/config.json`,
  JSON.stringify({
    version: 3,
    routes: [{ handle: 'filesystem' }, { src: '/(.*)', dest: '/api' }],
  }),
);
console.log('Built .vercel/output for the merchants server');
