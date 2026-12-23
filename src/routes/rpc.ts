/**
 * POST /rpc: a pass-through to the server's own Soroban RPC (`RPC_URL`), for the hosted demo (D25, R9.10).
 * Free public testnet RPCs throttle a browser after ~30–60 quick calls (HTTP 429), and some networks can't
 * reach Stellar's own RPC, so the live web app sends its reads here instead.
 * - Holds no keys and signs nothing: it forwards a single JSON-RPC call and returns the answer as is.
 * - Only the standard Soroban RPC methods the wallet uses; no batches; at most 256 KiB per request.
 * - CORS: the PWA origin (and the extension's, when its ID is configured).
 *
 * Roadmap: R9.10 · Design: Decision.md D25
 */
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import type { ServerEnv } from '../env.js';

export const RPC_METHODS = [
  'getHealth',
  'getNetwork',
  'getVersionInfo',
  'getLatestLedger',
  'getLedgers',
  'getLedgerEntries',
  'getFeeStats',
  'getEvents',
  'getTransaction',
  'getTransactions',
  'simulateTransaction',
  'sendTransaction',
] as const;
export const MAX_RPC_BODY = 256 * 1024;

const Call = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string().max(128), z.number()]),
  method: z.enum(RPC_METHODS),
  params: z.unknown().optional(),
});

export interface RpcDeps {
  /** The upstream call; the real one is `fetch` to `RPC_URL`. */
  forward?: (body: string) => Promise<Response>;
}

export function rpcRoutes(env: ServerEnv, deps: RpcDeps = {}): Hono {
  const upstream = env.config.rpcUrl;
  const forward =
    deps.forward ??
    ((body: string) =>
      fetch(upstream, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(25_000),
      }));
  const origins = [new URL(env.config.pwaOrigin).origin];
  if (env.config.extensionId !== undefined)
    origins.push(`chrome-extension://${env.config.extensionId}`);
  const app = new Hono();
  app.use(
    '/rpc',
    cors({
      origin: origins,
      allowMethods: ['POST'],
      allowHeaders: [
        'Content-Type',
        'X-Client-Name',
        'X-Client-Version',
        'X-App-Name',
        'X-App-Version',
      ],
      maxAge: 600,
    }),
  );

  const fail = (id: unknown, code: number, message: string) => ({
    jsonrpc: '2.0',
    id: typeof id === 'string' || typeof id === 'number' ? id : null,
    error: { code, message },
  });

  app.post('/rpc', async (c) => {
    const length = Number(c.req.header('content-length') ?? '0');
    if (length > MAX_RPC_BODY) return c.json(fail(null, -32600, 'Request too large'), 413);
    const text = await c.req.text();
    if (text.length > MAX_RPC_BODY) return c.json(fail(null, -32600, 'Request too large'), 413);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return c.json(fail(null, -32700, 'Parse error'), 400);
    }
    const call = Call.safeParse(json);
    if (!call.success) {
      const id = typeof json === 'object' && json !== null && 'id' in json ? json.id : null;
      return c.json(fail(id, -32601, 'Method not allowed here'), 400);
    }
    let res: Response;
    try {
      res = await forward(JSON.stringify(call.data));
    } catch {
      return c.json(fail(call.data.id, -32603, 'Stellar RPC unreachable'), 502);
    }
    const body = await res.text();
    return c.body(body, res.status === 200 ? 200 : 502, { 'Content-Type': 'application/json' });
  });
  return app;
}
