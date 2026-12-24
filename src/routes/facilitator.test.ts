/**
 * /facilitator for other shops (D34): the official HTTP client works against it, other networks and assets are
 * refused before any chain call, and the rate and fee-reserve limits hold at their boundaries.
 *
 * Roadmap: R10.09
 */
import type { FacilitatorClient } from '@x402/core/server';
import { HTTPFacilitatorClient } from '@x402/core/server';
import type { PaymentPayload, PaymentRequirements } from '@x402/core/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VALID } from '../../test/test-env.js';
import { parseServerEnv } from '../env.js';
import {
  facilitatorRoutes,
  RESERVE_STROOPS,
  SETTLE_WINDOW_MS,
  SETTLES_PER_WINDOW,
  VERIFIES_PER_WINDOW,
} from './facilitator.js';

const env = parseServerEnv(VALID);
const REQ: PaymentRequirements = {
  scheme: 'exact',
  network: 'stellar:testnet',
  asset: env.config.usdcSac,
  amount: '500000',
  payTo: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  maxTimeoutSeconds: 60,
  extra: {},
};
const PAYLOAD: PaymentPayload = {
  x402Version: 2,
  resource: { url: 'https://shop.example/x', description: '', mimeType: '' },
  accepted: REQ,
  payload: { transaction: 'AAAA' },
};

function setup(
  opts: { onChain?: number; xlm?: bigint; historyDown?: boolean; balanceDown?: boolean } = {},
) {
  let t = 1_000_000;
  const client = {
    verify: vi.fn(() => Promise.resolve({ isValid: true, payer: 'CPAYER' })),
    settle: vi.fn(() =>
      Promise.resolve({
        success: true,
        transaction: 'tx1',
        network: 'stellar:testnet' as const,
        payer: 'CPAYER',
      }),
    ),
    getSupported: vi.fn(() =>
      Promise.resolve({
        kinds: [{ x402Version: 2, scheme: 'exact', network: 'stellar:testnet' as const }],
        extensions: [],
        signers: {},
      }),
    ),
  } satisfies FacilitatorClient;
  const app = facilitatorRoutes(env, {
    client,
    account: {
      sentSince: () =>
        opts.historyDown === true
          ? Promise.reject(new Error('down'))
          : Promise.resolve(opts.onChain ?? 0),
      xlmBalance: () =>
        opts.balanceDown === true
          ? Promise.reject(new Error('down'))
          : Promise.resolve(opts.xlm ?? RESERVE_STROOPS),
    },
    now: () => t,
  });
  const post = (path: 'verify' | 'settle', body: unknown) =>
    app.request(`/facilitator/${path}`, { method: 'POST', body: JSON.stringify(body) });
  return { app, client, post, advance: (ms: number) => (t += ms) };
}
const BODY = { x402Version: 2, paymentPayload: PAYLOAD, paymentRequirements: REQ };

afterEach(() => vi.unstubAllGlobals());

describe('/facilitator', () => {
  it('works with the official HTTP client, given only our URL', async () => {
    const f = setup();
    vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
      f.app.request(new URL(url).pathname, init),
    );
    const http = new HTTPFacilitatorClient({ url: 'https://penny.example/facilitator' });
    expect((await http.getSupported()).kinds[0]?.network).toBe('stellar:testnet');
    expect(await http.verify(PAYLOAD, REQ)).toMatchObject({ isValid: true });
    expect(await http.settle(PAYLOAD, REQ)).toMatchObject({ success: true, transaction: 'tx1' });
    expect(f.client.settle).toHaveBeenCalledWith(
      expect.objectContaining({ payload: PAYLOAD.payload }),
      expect.objectContaining({ amount: '500000', payTo: REQ.payTo }),
    );
  });

  it('refuses another network, another asset and junk without touching the chain', async () => {
    const f = setup();
    const other = { ...REQ, network: 'stellar:pubnet' as const };
    const fake = { ...REQ, asset: 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F' };
    for (const body of [
      { ...BODY, paymentRequirements: other },
      { ...BODY, paymentRequirements: fake },
      { ...BODY, paymentPayload: { ...PAYLOAD, accepted: fake } },
      { paymentPayload: PAYLOAD },
      'junk',
      { ...BODY, pad: 'x'.repeat(70_000) },
    ]) {
      expect((await f.post('settle', body)).status).toBe(400);
      expect((await f.post('verify', body)).status).toBe(400);
    }
    expect(f.client.settle).not.toHaveBeenCalled();
    expect(f.client.verify).not.toHaveBeenCalled();
  });

  it('settles up to the limit per minute, then again when the minute has passed', async () => {
    const f = setup();
    for (let i = 0; i < SETTLES_PER_WINDOW; i++)
      expect((await f.post('settle', BODY)).status).toBe(200);
    const res = await f.post('settle', BODY);
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('60');
    f.advance(SETTLE_WINDOW_MS);
    expect((await f.post('settle', BODY)).status).toBe(200);
  });

  it('counts payments other server instances sent; an unreadable history falls back to memory', async () => {
    expect((await setup({ onChain: SETTLES_PER_WINDOW - 1 }).post('settle', BODY)).status).toBe(
      200,
    );
    expect((await setup({ onChain: SETTLES_PER_WINDOW }).post('settle', BODY)).status).toBe(429);
    expect((await setup({ historyDown: true }).post('settle', BODY)).status).toBe(200);
  });

  it('keeps the reserve for our own shops: fine at it, refused just below', async () => {
    expect((await setup({ xlm: RESERVE_STROOPS }).post('settle', BODY)).status).toBe(200);
    const low = setup({ xlm: RESERVE_STROOPS - 1n });
    expect((await low.post('settle', BODY)).status).toBe(503);
    expect(low.client.settle).not.toHaveBeenCalled();
  });

  it('tells the shop nothing was submitted when it refuses, so the buyer is told the payment failed', async () => {
    for (const [opts, reason] of [
      [{ balanceDown: true }, 'network_unavailable'],
      [{ xlm: 1n }, 'facilitator_low_on_fees'],
      [{ onChain: SETTLES_PER_WINDOW }, 'rate_limited'],
    ] as const) {
      const f = setup(opts);
      expect(await (await f.post('settle', BODY)).json()).toMatchObject({
        success: false,
        errorReason: reason,
        transaction: '',
      });
      expect(f.client.settle).not.toHaveBeenCalled();
    }
    // Once settling has started nobody knows, so it must not say "not submitted".
    const f = setup();
    f.client.settle.mockRejectedValueOnce(new Error('connection lost'));
    const res = await f.post('settle', BODY);
    expect(res.status).toBe(502);
    expect(await res.json()).not.toHaveProperty('success');
  });

  it('limits checks separately', async () => {
    const f = setup();
    for (let i = 0; i < VERIFIES_PER_WINDOW; i++) await f.post('verify', BODY);
    expect((await f.post('verify', BODY)).status).toBe(429);
    expect((await f.post('settle', BODY)).status).toBe(200);
  });
});
