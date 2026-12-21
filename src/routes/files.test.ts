/**
 * GET /files/:id: a 402 for 0.25 USDC by our USDC contract ID, above Penny's auto-pay limit so it always
 * asks; 404 with no paywall for unknown or path-like ids; only allowlisted types.
 *
 * Roadmap: R4.05 · Req: M3
 */
import { DEFAULT_SETTINGS } from '@penny/core';
import { decodePaymentRequiredHeader } from '@x402/core/http';
import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { VALID } from '../../test/test-env.js';
import { parseServerEnv } from '../env.js';
import { createFacilitator } from '../facilitator.js';
import { ARTICLE_PRICE } from './article.js';
import { FILE_PRICE, fileRoutes, loadFiles } from './files.js';

const env = parseServerEnv(VALID);
const app = () => fileRoutes(env, createFacilitator(env).client);

describe('GET /files/:id', () => {
  it('ships the demo files, allowlisted types only', () => {
    const files = loadFiles();
    expect([...files.keys()].sort()).toEqual([
      'paid-web-sample.csv',
      'stellar-testnet-cheatsheet.txt',
    ]);
    for (const f of files.values()) expect(f.bytes.length).toBeGreaterThan(0);
  });

  it('asks for 0.25 USDC by our USDC contract ID, paid to the files merchant', async () => {
    const res = await app().request('/files/stellar-testnet-cheatsheet.txt');
    expect(res.status).toBe(402);
    const required = decodePaymentRequiredHeader(res.headers.get('PAYMENT-REQUIRED') ?? '');
    expect(required.accepts).toHaveLength(1);
    expect(required.accepts[0]).toMatchObject({
      scheme: 'exact',
      network: 'stellar:testnet',
      amount: FILE_PRICE,
      asset: env.config.usdcSac,
      payTo: Keypair.fromSecret(env.merchantSecrets.files).publicKey(),
    });
  });

  it('is priced above the auto-pay limit (always asks); the article is under it', () => {
    expect(BigInt(FILE_PRICE)).toBeGreaterThan(BigInt(DEFAULT_SETTINGS.autoPayLimit));
    expect(BigInt(ARTICLE_PRICE)).toBeLessThanOrEqual(BigInt(DEFAULT_SETTINGS.autoPayLimit));
  });

  it('returns 404 without a paywall for unknown or path-like ids', async () => {
    for (const path of ['/files/nope.txt', '/files/..%2F..%2Fenv', '/files/paid-web-sample']) {
      const res = await app().request(path);
      expect(res.status, path).toBe(404);
      expect(res.headers.get('PAYMENT-REQUIRED'), path).toBeNull();
    }
  });
});
