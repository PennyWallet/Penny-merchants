/**
 * Hono app on :8787: demo merchants, faucet, fee sponsor (/relay), RPC pass-through, health. Validates the env
 * and refuses to boot with a bad one.
 *
 * Roadmap: R4.02, R4.03, R4.04, R4.05, R4.06, R4.08, R4.09, R4.11 · Design: ARCHITECTURE.md §8.5
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { Keypair } from '@stellar/stellar-sdk';
import { Hono } from 'hono';
import { recentOperations } from './account-activity.js';
import { parseServerEnv, type ServerEnv } from './env.js';
import { createFacilitator } from './facilitator.js';
import { aiRoutes } from './routes/ai.js';
import { articleRoutes } from './routes/article.js';
import { drainRoutes } from './routes/drain.js';
import { facilitatorRoutes, SETTLES_PER_WINDOW } from './routes/facilitator.js';
import { faucetRoutes, rpcFaucetChain } from './routes/faucet.js';
import { fileRoutes } from './routes/files.js';
import { healthRoutes, rpcHealthProbe } from './routes/health.js';
import { indexRoutes } from './routes/index.js';
import { paidCors } from './routes/paywall.js';
import { relayRoutes, rpcRelayChain } from './routes/relay.js';
import { rpcRoutes } from './routes/rpc.js';
import { repeatDroppedReads } from './rpc-fetch.js';
import type { VisitorOf } from './visitor-limit.js';

/** `visitorOf` turns on the per-visitor limits; only a host that vouches for the visitor's address passes it. */
export function createApp(env: ServerEnv, visitorOf?: VisitorOf): Hono {
  const app = new Hono();
  // Every response; each route sets its own CORS.
  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
  });
  app.route('/', indexRoutes(env));
  app.get('/ping', (c) => c.json({ ok: true, network: env.config.network }));
  // One in-process facilitator (D23) settles every paid route, x402 and MPP (D38).
  const facilitator = createFacilitator(env);
  const probe = rpcHealthProbe(env);
  app.use('/article/*', paidCors(env));
  app.use('/files/*', paidCors(env));
  app.use('/drain/*', paidCors(env));
  app.use('/ai/*', paidCors(env));
  app.route('/', articleRoutes(env, facilitator.client));
  app.route('/', fileRoutes(env, facilitator.client));
  app.route('/', drainRoutes(env, facilitator.client));
  app.route('/', aiRoutes(env, facilitator.client));
  app.route('/', faucetRoutes(env, { chain: rpcFaucetChain(env) }));
  app.route('/', rpcRoutes(env, { visitorOf }));
  app.route(
    '/',
    relayRoutes(
      env,
      env.relaySponsorSecret === undefined
        ? undefined
        : { chain: rpcRelayChain(env, env.relaySponsorSecret), visitorOf },
    ),
  );
  app.route('/', healthRoutes(env, { probe, facilitator: facilitator.client }));
  // The same facilitator over HTTP, for shops we don't run (D34).
  const feeAccount = Keypair.fromSecret(env.facilitatorSecret).publicKey();
  app.route(
    '/',
    facilitatorRoutes(env, {
      client: facilitator.client,
      account: {
        sentSince: async (since) =>
          (await recentOperations(env.config.horizonUrl, feeAccount, SETTLES_PER_WINDOW)).filter(
            (op) => op.at > since,
          ).length,
        xlmBalance: () => probe.xlmBalance(feeAccount),
      },
    }),
  );
  return app;
}

/** Loads the hub's .env (never printed), validates it, and starts listening. */
export function start(processEnv: NodeJS.ProcessEnv = process.env): ReturnType<typeof serve> {
  const env = parseServerEnv(processEnv);
  repeatDroppedReads([env.config.rpcUrl, env.config.horizonUrl]);
  const app = createApp(env);
  return serve({ fetch: app.fetch, port: env.port }, (info) => {
    console.log(`Penny merchants on http://localhost:${info.port} (stellar:testnet)`);
  });
}

const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const envFile = fileURLToPath(new URL('../../../.env', import.meta.url));
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  try {
    start();
  } catch (e) {
    console.error(e instanceof Error ? e.message : 'Invalid environment');
    process.exit(1);
  }
}
