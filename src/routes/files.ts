/**
 * GET /files/:id : x402, 0.25 USDC, paid to the files merchant. 0.25 is above Penny's auto-pay limit
 * (0.10), so Penny always asks before paying (M3).
 * - Files are looked up by name in a map built at startup from `content/files/`, so a request can never
 *   name a path; unknown ids get a 404 BEFORE any paywall.
 * - Only allowlisted types are served, always as an attachment with `nosniff` (set app-wide).
 *
 * Roadmap: R4.05 · Req: M3 · Design: ARCHITECTURE.md §8.5
 */
import { readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FacilitatorClient } from '@x402/core/server';
import { Keypair } from '@stellar/stellar-sdk';
import { Hono } from 'hono';
import type { ServerEnv } from '../env.js';
import { paywall } from './paywall.js';

/** 0.25 USDC in base units (7 decimals). */
export const FILE_PRICE = '2500000';
const FILES_DIR = fileURLToPath(new URL('../content/files/', import.meta.url));
const ID = /^[a-z0-9-]+\.[a-z0-9]+$/;
const TYPES: Record<string, string> = {
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json',
};

export interface DemoFile {
  id: string;
  contentType: string;
  bytes: Uint8Array;
}

export function loadFiles(dir: string = FILES_DIR): Map<string, DemoFile> {
  const files = new Map<string, DemoFile>();
  for (const id of readdirSync(dir)) {
    const contentType = TYPES[extname(id)];
    if (contentType === undefined || !ID.test(id)) continue;
    files.set(id, { id, contentType, bytes: new Uint8Array(readFileSync(join(dir, id))) });
  }
  return files;
}

export function fileRoutes(
  env: ServerEnv,
  facilitator: FacilitatorClient,
  files: Map<string, DemoFile> = loadFiles(),
): Hono {
  const payTo = Keypair.fromSecret(env.merchantSecrets.files).publicKey();
  const app = new Hono();
  // Checked before the paywall: nobody is asked to pay for a file that does not exist.
  app.use('/files/:id', async (c, next) => {
    if (!files.has(c.req.param('id'))) return c.notFound();
    await next();
  });
  app.use(
    paywall(env, facilitator, {
      pattern: 'GET /files/:id',
      amount: FILE_PRICE,
      payTo,
      description: 'Penny demo file download',
      mimeType: 'application/octet-stream',
    }),
  );
  app.get('/files/:id', (c) => {
    const file = files.get(c.req.param('id'));
    if (file === undefined) return c.notFound();
    return c.body(new Uint8Array(file.bytes), 200, {
      'Content-Type': file.contentType,
      'Content-Disposition': `attachment; filename="${file.id}"`,
    });
  });
  return app;
}
