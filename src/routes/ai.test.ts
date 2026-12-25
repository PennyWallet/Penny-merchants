/**
 * GET /ai/answer: the MPP offer, what the facilitator is asked to settle, and every refusal. The facilitator
 * is a fake; the real payment is in the testnet run (scripts/integration.ts).
 *
 * Roadmap: R4.04 · Req: M2
 */
import { Keypair } from '@stellar/stellar-sdk';
import type { FacilitatorClient } from '@x402/core/server';
import { Challenge, Credential, Receipt } from 'mppx';
import { describe, expect, it, vi } from 'vitest';
import { VALID } from '../../test/test-env.js';
import { parseServerEnv } from '../env.js';
import { aiRoutes, ANSWER_PRICE, answerFor, NOTE } from './ai.js';

const env = parseServerEnv(VALID);
const PAY_TO = Keypair.fromSecret(env.merchantSecrets.ai).publicKey();
const TX = 'ab'.repeat(32);
type Settle = Awaited<ReturnType<FacilitatorClient['settle']>>;

function shop(result: Partial<Settle> = {}, e = env) {
  const settle = vi.fn<FacilitatorClient['settle']>(() =>
    Promise.resolve({ success: true, transaction: TX, network: 'stellar:testnet', ...result }),
  );
  return { settle, app: aiRoutes(e, { settle } as unknown as FacilitatorClient) };
}
const pay = (challenge: Challenge.Challenge, payload: Record<string, unknown>) => ({
  headers: { Authorization: Credential.serialize(Credential.from({ challenge, payload })) },
});
const SIGNED = { type: 'transaction', transaction: 'AAAA' };

describe('GET /ai/answer', () => {
  it('offers 0.02 USDC by our contract ID, to the AI merchant, with the fee paid by the shop', async () => {
    const res = await shop().app.request('/ai/answer');
    expect(res.status).toBe(402);
    const challenge = Challenge.fromResponse(res);
    expect(challenge).toMatchObject({ method: 'stellar', intent: 'charge' });
    expect(challenge.request).toMatchObject({
      amount: ANSWER_PRICE,
      currency: env.config.usdcSac,
      recipient: PAY_TO,
      methodDetails: {
        network: 'stellar:testnet',
        feePayer: true,
        credentialTypes: ['transaction'],
      },
    });
    expect(challenge.expires).toBeDefined();
  });

  it('settles the signed transfer at our own price and payee, then answers with a receipt', async () => {
    const { app, settle } = shop();
    const challenge = Challenge.fromResponse(await app.request('/ai/answer?q=what+is+mpp'));
    const res = await app.request('/ai/answer?q=what+is+mpp', pay(challenge, SIGNED));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...answerFor('mpp'), note: NOTE });
    expect(Receipt.fromResponse(res).reference).toBe(TX);
    expect(settle).toHaveBeenCalledTimes(1);
    const [payload, requirements] = settle.mock.calls[0] ?? [];
    expect(payload?.payload).toEqual({ transaction: 'AAAA' });
    expect(requirements).toMatchObject({
      amount: ANSWER_PRICE,
      payTo: PAY_TO,
      asset: env.config.usdcSac,
    });
  });

  it('never settles for a challenge it did not sign, an edited one, or another payment type', async () => {
    const { app, settle } = shop();
    const good = Challenge.fromResponse(await app.request('/ai/answer'));
    const cheaper = { ...good, request: { ...good.request, amount: '1' } };
    const other = shop({}, { ...env, mppSecretKey: 'n'.repeat(40) });
    const foreign = Challenge.fromResponse(await other.app.request('/ai/answer'));
    for (const [challenge, payload] of [
      [cheaper, SIGNED],
      [foreign, SIGNED],
      [good, { type: 'hash', hash: TX }],
    ] as const) {
      expect((await app.request('/ai/answer', pay(challenge, payload))).status).toBe(402);
    }
    expect(settle).not.toHaveBeenCalled();
  });

  it('a refused payment gets a new offer; a sent but unconfirmed one gets 502, not a price', async () => {
    const refused = shop({ success: false, transaction: '', errorReason: 'nope' });
    const a = Challenge.fromResponse(await refused.app.request('/ai/answer'));
    const again = await refused.app.request('/ai/answer', pay(a, SIGNED));
    expect(again.status).toBe(402);
    expect(again.headers.get('Payment-Receipt')).toBeNull();

    const sent = shop({ success: false, transaction: TX, errorReason: 'timeout' });
    const b = Challenge.fromResponse(await sent.app.request('/ai/answer'));
    const lost = await sent.app.request('/ai/answer', pay(b, SIGNED));
    expect(lost.status).toBe(502);
    expect(lost.headers.get('WWW-Authenticate')).toBeNull();
    expect(await lost.json()).toEqual({ error: 'payment_unconfirmed', transaction: TX });
  });

  it('a browser gets the pay page with the offer still in the header, then an answer page', async () => {
    const { app } = shop();
    const accept = { Accept: 'text/html' };
    const res = await app.request('http://localhost:8787/ai/answer', { headers: accept });
    expect(res.status).toBe(402);
    const page = await res.text();
    expect(page).toContain('0.02 test USDC');
    expect(page).toContain('HTTP 402, MPP');
    const init = pay(Challenge.fromResponse(res), SIGNED);
    const paid = await app.request('/ai/answer', { headers: { ...init.headers, ...accept } });
    expect(paid.headers.get('Content-Type')).toContain('text/html');
    expect(paid.headers.get('Payment-Receipt')).not.toBeNull();
    expect(await paid.text()).toContain(NOTE);
  });

  it('asks for no payment when the question is too long or the route is off', async () => {
    expect((await shop().app.request(`/ai/answer?q=${'a'.repeat(201)}`)).status).toBe(400);
    const { mppSecretKey: _off, ...rest } = env;
    expect((await shop({}, rest).app.request('/ai/answer')).status).toBe(503);
  });

  it('answers 502, never a new price, when settling fails with an error', async () => {
    const settle = () => Promise.reject(new Error('RPC timed out'));
    const app = aiRoutes(env, { settle } as unknown as FacilitatorClient);
    const challenge = Challenge.fromResponse(await app.request('/ai/answer'));
    const res = await app.request('/ai/answer', pay(challenge, SIGNED));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'payment_unconfirmed' });
    expect(res.headers.get('WWW-Authenticate')).toBeNull();
  });
});
