/**
 * POST /faucet: 2 USDC per claim, one claim per wallet per 10 minutes (boundaries == and +1), concurrent
 * claims for one wallet pay once, an empty faucet says so, a failed send frees the claim, CORS is the PWA only.
 * The chain is faked: no testnet in unit tests.
 *
 * Roadmap: R4.06 · Req: M5, W4
 */
import { describe, expect, it } from 'vitest';
import { VALID } from '../../test/test-env.js';
import { parseServerEnv } from '../env.js';
import {
  CLAIM_INTERVAL_MS,
  FAUCET_AMOUNT,
  faucetRoutes,
  REFILL_BELOW,
  type FaucetChain,
} from './faucet.js';

const env = parseServerEnv(VALID);
const WALLET = 'CD6V3XROGIJSNCVNI2HHZK5MCEM26PV2YUZLP7GVI5TXYJUGUGG46DOP';
const OTHER = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';

function setup(
  balance = 100n * FAUCET_AMOUNT,
  fail = false,
  walletHolds = 0n,
  paidAgo?: number,
  refillAdds = 0n,
) {
  let t = 1_000_000;
  const sent: Array<{ to: string; amount: bigint }> = [];
  let held = balance;
  let refills = 0;
  const chain: FaucetChain = {
    address: 'GFAUCET',
    balance: () => Promise.resolve(held),
    walletBalance: () => Promise.resolve(walletHolds),
    // What another server instance would see on-chain.
    lastPaidAt: () =>
      paidAgo === -1
        ? Promise.reject(new Error('horizon down'))
        : Promise.resolve(paidAgo === undefined ? undefined : 1_000_000 - paidAgo),
    refill: () => {
      refills++;
      if (refillAdds === 0n) return Promise.reject(new Error('no offers'));
      held += refillAdds;
      return Promise.resolve();
    },
    send: async (to, amount) => {
      await new Promise((r) => setTimeout(r, 5));
      if (fail) throw new Error('rpc down');
      held -= amount;
      sent.push({ to, amount });
      return `tx${sent.length}`;
    },
  };
  const app = faucetRoutes(env, { chain, now: () => t });
  const claim = (wallet: unknown, headers: Record<string, string> = {}) =>
    app.request('/faucet', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ wallet }),
    });
  return { claim, sent, refills: () => refills, advance: (ms: number) => (t += ms) };
}

describe('POST /faucet', () => {
  it('sends 2 USDC and returns the tx hash', async () => {
    const f = setup();
    const res = await f.claim(WALLET);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, amount: '20000000', tx: 'tx1' });
    expect(f.sent).toEqual([{ to: WALLET, amount: 20_000_000n }]);
  });

  it('one claim per wallet per 10 minutes: refused just before, allowed at exactly 10 min', async () => {
    const f = setup();
    expect((await f.claim(WALLET)).status).toBe(200);
    f.advance(CLAIM_INTERVAL_MS - 1);
    const early = await f.claim(WALLET);
    expect(early.status).toBe(429);
    expect(early.headers.get('Retry-After')).toBe('1');
    expect(await early.json()).toMatchObject({ error: 'rate_limited' });
    f.advance(1);
    expect((await f.claim(WALLET)).status).toBe(200);
    expect(f.sent).toHaveLength(2);
  });

  it('sees a claim another server instance paid: refused just before 10 min, allowed at exactly 10 min', async () => {
    const early = setup(100n * FAUCET_AMOUNT, false, 0n, CLAIM_INTERVAL_MS - 1);
    const res = await early.claim(WALLET);
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: 'rate_limited', retryAfterSeconds: 1 });
    expect(early.sent).toEqual([]);
    const due = setup(100n * FAUCET_AMOUNT, false, 0n, CLAIM_INTERVAL_MS);
    expect((await due.claim(WALLET)).status).toBe(200);
  });

  it('an unreadable history falls back to the in-memory limit', async () => {
    const f = setup(100n * FAUCET_AMOUNT, false, 0n, -1);
    expect((await f.claim(WALLET)).status).toBe(200);
    expect((await f.claim(WALLET)).status).toBe(429);
  });

  it('the limit is per wallet', async () => {
    const f = setup();
    expect((await f.claim(WALLET)).status).toBe(200);
    expect((await f.claim(OTHER)).status).toBe(200);
  });

  it('concurrent claims for one wallet pay once', async () => {
    const f = setup();
    const statuses = (await Promise.all([f.claim(WALLET), f.claim(WALLET), f.claim(WALLET)])).map(
      (r) => r.status,
    );
    expect(statuses.sort()).toEqual([200, 429, 429]);
    expect(f.sent).toHaveLength(1);
  });

  it('an empty faucet says so with its address, and does not use up the claim', async () => {
    const f = setup(FAUCET_AMOUNT - 1n);
    const res = await f.claim(WALLET);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'faucet_empty', faucet: 'GFAUCET' });
    expect((await f.claim(WALLET)).status).toBe(503); // not 429: the claim was released
    expect(f.sent).toHaveLength(0);
  });

  it('refills itself when low, so the sixth visitor of a 5-claim faucet is paid too', async () => {
    const f = setup(5n * FAUCET_AMOUNT, false, 0n, undefined, 50n * FAUCET_AMOUNT);
    for (let i = 0; i < 6; i++) {
      expect((await f.claim(i % 2 === 0 ? WALLET : OTHER)).status, `claim ${i + 1}`).toBe(200);
      f.advance(CLAIM_INTERVAL_MS);
    }
    expect(f.sent).toHaveLength(6);
    expect(f.refills()).toBe(1);
  });

  it('refills just below the threshold, not at it', async () => {
    const at = setup(REFILL_BELOW, false, 0n, undefined, FAUCET_AMOUNT);
    expect((await at.claim(WALLET)).status).toBe(200);
    expect(at.refills()).toBe(0);
    const below = setup(REFILL_BELOW - 1n, false, 0n, undefined, FAUCET_AMOUNT);
    expect((await below.claim(WALLET)).status).toBe(200);
    expect(below.refills()).toBe(1);
  });

  it('a failed refill still pays from what is left', async () => {
    const f = setup(FAUCET_AMOUNT);
    expect((await f.claim(WALLET)).status).toBe(200);
    expect(f.refills()).toBe(1);
  });

  it('a failed send frees the claim so the wallet can retry', async () => {
    const f = setup(100n * FAUCET_AMOUNT, true);
    expect((await f.claim(WALLET)).status).toBe(502);
    expect((await f.claim(WALLET)).status).toBe(502);
  });

  it('refuses anything that is not a smart-account C-address', async () => {
    const f = setup();
    for (const wallet of [
      undefined,
      42,
      'GAFDJKE6M6WVOE2UGX67EIIYP5HXL7625W5DIYXJTFKX7R4VQIF2YFVX',
      'C123',
    ]) {
      expect((await f.claim(wallet)).status, String(wallet)).toBe(400);
    }
    expect(f.sent).toHaveLength(0);
  });

  it('refuses a wallet that already holds 2 USDC (on-chain check, survives restarts); 1 unit less is fine', async () => {
    const full = setup(100n * FAUCET_AMOUNT, false, FAUCET_AMOUNT);
    const res = await full.claim(WALLET);
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: 'has_funds' });
    expect(full.sent).toEqual([]);
    const almost = setup(100n * FAUCET_AMOUNT, false, FAUCET_AMOUNT - 1n);
    expect((await almost.claim(WALLET)).status).toBe(200);
  });

  it('allows the PWA origin only (CORS)', async () => {
    const f = setup();
    const ok = await f.claim(WALLET, { Origin: env.config.pwaOrigin });
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe(env.config.pwaOrigin);
    const other = await f.claim(OTHER, { Origin: 'https://evil.example' });
    expect(other.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});
