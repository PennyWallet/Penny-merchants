/**
 * Vercel entry (D25): the same Hono app as `src/server.ts`, served as one function. `vercel-build.mjs` bundles
 * it (with `@penny/core`'s TypeScript) into a Build Output API function, since Vercel won't compile workspace TS. The env comes from the
 * Vercel project's encrypted environment variables (never from a file), validated exactly as locally; a bad
 * env fails every request with the key names only.
 *
 * Roadmap: R9.10 · Design: Decision.md D25
 */
import { getRequestListener } from '@hono/node-server';
import { Hono } from 'hono';
import { parseServerEnv } from './env.js';
import { withForwardedProto } from './forwarded-proto.js';
import { repeatDroppedReads } from './rpc-fetch.js';
import { createApp } from './server.js';
import { vercelVisitor } from './visitor-limit.js';

function build(): Hono {
  try {
    const env = parseServerEnv(process.env);
    repeatDroppedReads([env.config.rpcUrl, env.config.horizonUrl]);
    return createApp(env, vercelVisitor);
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Invalid environment';
    const broken = new Hono();
    broken.all('*', (c) => c.json({ ok: false, error: 'misconfigured', message }, 500));
    return broken;
  }
}

// A plain Node (req, res) listener: the launcher Vercel's Node runtime calls for a prebuilt function.
const app = build();

// The URLs the shops print (pay links, QR codes, x402 resource) must say https, as the visitor used.
export default getRequestListener((req: Request) => app.fetch(withForwardedProto(req)));
