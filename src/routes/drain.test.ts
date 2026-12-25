/**
 * GET /drain: the start page is free; numbered pages ask 0.09 USDC, lead to the next one and end at a fixed
 * page; other numbers get a 404 before any paywall. No testnet: the limits stopping it is the extension run.
 *
 * Roadmap: R4.11 · Req: M4
 */
import { decodePaymentRequiredHeader } from '@x402/core/http';
import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { VALID } from '../../test/test-env.js';
import { parseServerEnv } from '../env.js';
import { createFacilitator } from '../facilitator.js';
import { DRAIN_LAST, DRAIN_PRICE, drainPage, drainRoutes, renderDrainPage } from './drain.js';

const env = parseServerEnv(VALID);
const app = () => drainRoutes(env, createFacilitator(env).client);

describe('GET /drain', () => {
  it('starts with a free page that never moves on by itself', async () => {
    const res = await app().request('/drain');
    expect(res.status).toBe(200);
    expect(res.headers.get('PAYMENT-REQUIRED')).toBeNull();
    const text = await res.text();
    expect(text).toContain('href="/drain/1"');
    expect(text).not.toContain('http-equiv="refresh"');
  });

  it('asks 0.09 USDC by our USDC contract ID for a numbered page', async () => {
    const res = await app().request('/drain/1');
    expect(res.status).toBe(402);
    const required = decodePaymentRequiredHeader(res.headers.get('PAYMENT-REQUIRED') ?? '');
    expect(required.accepts).toHaveLength(1);
    expect(required.accepts[0]).toMatchObject({
      network: 'stellar:testnet',
      amount: '900000',
      asset: env.config.usdcSac,
      payTo: Keypair.fromSecret(env.merchantSecrets.article).publicKey(),
    });
  });

  it('the unpaid page does not reload or move on, so a refusal ends the loop', async () => {
    const res = await app().request('http://localhost:8787/drain/3', {
      headers: { Accept: 'text/html', 'User-Agent': 'Mozilla/5.0' },
    });
    expect(res.status).toBe(402);
    const text = await res.text();
    expect(text).toContain('0.09 test USDC');
    // Paying in the web app leaves the loop, so this page must not offer it (R9.30).
    expect(text).not.toContain('/pay?url=');
    expect(text).toContain('click anything here');
    expect(text).not.toContain('http-equiv="refresh"');
  });

  it('a paid page opens the next one, and the last page stops', async () => {
    expect(String(await renderDrainPage(1))).toContain('content="1; url=/drain/2"');
    expect(String(await renderDrainPage(DRAIN_LAST - 1))).toContain(`url=/drain/${DRAIN_LAST}"`);
    expect(String(await renderDrainPage(DRAIN_LAST))).not.toContain('http-equiv="refresh"');
  });

  it('goes far enough to pass the 1 USDC site budget from a fresh day', () => {
    expect(BigInt(DRAIN_PRICE) * BigInt(DRAIN_LAST)).toBeGreaterThan(10_000_000n);
  });

  it('returns 404 without a paywall for any other page', async () => {
    for (const n of ['0', '01', `${DRAIN_LAST + 1}`, '100', '-1', '1.5', '1e1', 'x', '..%2Fenv']) {
      expect(drainPage(n), n).toBeUndefined();
      const res = await app().request(`/drain/${n}`);
      expect(res.status, n).toBe(404);
      expect(res.headers.get('PAYMENT-REQUIRED'), n).toBeNull();
    }
  });
});
