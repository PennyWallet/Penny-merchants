/**
 * POST /faucet: 2 USDC per claim, one claim per wallet per 10 minutes (boundaries == and +1), concurrent
 * claims for one wallet pay once, an empty faucet says so, a failed send frees the claim, CORS is the PWA only.
 * The chain is faked: no testnet in unit tests.
 *
 * Roadmap: R4.06 · Req: M5, W4
 */
import {
  Account,
  Address,
  Keypair,
  nativeToScVal,
  rpc,
  StrKey,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountAt } from '../../test/ledger-account.js';
import { VALID } from '../../test/test-env.js';
import { parseServerEnv } from '../env.js';
import {
  CLAIM_INTERVAL_MS,
  CLAIMS_PER_HOUR,
  FAUCET_AMOUNT,
  faucetRoutes,
  HOUR_MS,
  REFILL_BELOW,
  rpcFaucetChain,
  runsWasm,
  type FaucetChain,
} from './faucet.js';

const env = parseServerEnv(VALID);
const WALLET = 'CD6V3XROGIJSNCVNI2HHZK5MCEM26PV2YUZLP7GVI5TXYJUGUGG46DOP';
const OTHER = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';

const START = 10 * HOUR_MS;
const wallets = (n: number) =>
  Array.from({ length: n }, () => StrKey.encodeContract(Keypair.random().rawPublicKey()));

function setup(
  balance = 100n * FAUCET_AMOUNT,
  fail = false,
  walletHolds = 0n,
  paidAgo?: number,
  refillAdds = 0n,
  more: { deployed?: boolean; othersPaidAgo?: number[]; paidMeanwhile?: boolean } = {},
) {
  let t = START;
  const sent: Array<{ to: string; amount: bigint }> = [];
  let held = balance;
  let refills = 0;
  const chain: FaucetChain = {
    address: 'GFAUCET',
    balance: () => Promise.resolve(held),
    walletBalance: () => Promise.resolve(walletHolds),
    // What another server instance would see on-chain.
    recentPayments: () =>
      paidAgo === -1
        ? Promise.reject(new Error('horizon down'))
        : Promise.resolve([
            ...(paidAgo === undefined ? [] : [{ to: WALLET, at: START - paidAgo }]),
            ...(more.othersPaidAgo ?? []).map((ago) => ({ to: OTHER, at: START - ago })),
          ]),
    isPennyWallet: () => Promise.resolve(more.deployed ?? true),
    refill: () => {
      refills++;
      if (refillAdds === 0n) return Promise.reject(new Error('no offers'));
      held += refillAdds;
      return Promise.resolve();
    },
    send: async (to, amount) => {
      await new Promise((r) => setTimeout(r, 5));
      if (fail) throw new Error('rpc down');
      if (more.paidMeanwhile) return undefined;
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

  it('refuses an address with no Penny wallet behind it, and keeps no claim against it', async () => {
    const f = setup(100n * FAUCET_AMOUNT, false, 0n, undefined, 0n, { deployed: false });
    for (let i = 0; i < 2; i++) {
      const res = await f.claim(WALLET);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: 'unknown_wallet' });
    }
    expect(f.sent).toHaveLength(0);
  });

  it('pays 30 different wallets an hour even when more ask at once; again after exactly 60 min', async () => {
    const f = setup();
    const statuses = (await Promise.all(wallets(CLAIMS_PER_HOUR + 5).map((w) => f.claim(w)))).map(
      (r) => r.status,
    );
    expect(statuses.filter((s) => s === 200)).toHaveLength(CLAIMS_PER_HOUR);
    expect(statuses.filter((s) => s === 429)).toHaveLength(5);
    f.advance(HOUR_MS - 1);
    const early = await f.claim(WALLET);
    expect(early.headers.get('Retry-After')).toBe('1');
    expect(await early.json()).toMatchObject({ error: 'faucet_busy' });
    f.advance(1);
    expect((await f.claim(WALLET)).status).toBe(200); // the refusal didn't use up this wallet's claim
  });

  it('counts what other server instances paid in the last hour, and nothing older', async () => {
    const paidAgo = (n: number, ago: number) =>
      setup(100n * FAUCET_AMOUNT, false, 0n, undefined, 0n, {
        othersPaidAgo: Array.from({ length: n }, () => ago),
      });
    expect((await paidAgo(CLAIMS_PER_HOUR, HOUR_MS - 1).claim(WALLET)).status).toBe(429);
    expect((await paidAgo(CLAIMS_PER_HOUR - 1, HOUR_MS - 1).claim(WALLET)).status).toBe(200);
    expect((await paidAgo(CLAIMS_PER_HOUR, HOUR_MS).claim(WALLET)).status).toBe(200);
  });

  it('a failed send does not count toward the hourly limit', async () => {
    const f = setup(100n * FAUCET_AMOUNT, true);
    for (const w of wallets(CLAIMS_PER_HOUR + 1)) expect((await f.claim(w)).status).toBe(502);
  });

  it('says the wallet has funds when another server paid it meanwhile, and does not count that', async () => {
    const f = setup(100n * FAUCET_AMOUNT, false, 0n, undefined, 0n, { paidMeanwhile: true });
    for (const w of wallets(CLAIMS_PER_HOUR + 1)) {
      const res = await f.claim(w);
      expect(res.status).toBe(429);
      expect(await res.json()).toMatchObject({ error: 'has_funds' });
    }
  });

  it('allows the PWA origin only (CORS)', async () => {
    const f = setup();
    const ok = await f.claim(WALLET, { Origin: env.config.pwaOrigin });
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe(env.config.pwaOrigin);
    const other = await f.claim(OTHER, { Origin: 'https://evil.example' });
    expect(other.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});

describe('paying while another server pays from the same account', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** A ledger where the other server's payment lands right after our first look at the wallet. */
  function ledger(otherPays: string) {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const address = Keypair.fromSecret(env.faucetSecret).publicKey();
    let used = 1n; // the last number the faucet's account used
    let held = 0n;
    let other: string | undefined = otherPays;
    const server = rpc.Server.prototype;
    vi.spyOn(server, 'getAccount').mockImplementation(() =>
      Promise.resolve(new Account(address, String(used))),
    );
    vi.spyOn(server, 'simulateTransaction').mockImplementation(() => {
      const retval = nativeToScVal(held, { type: 'i128' });
      if (other !== undefined) {
        used++;
        if (other === WALLET) held += FAUCET_AMOUNT;
        other = undefined;
      }
      return Promise.resolve({ transactionData: {}, result: { retval } } as never);
    });
    vi.spyOn(server, 'prepareTransaction').mockImplementation((tx) =>
      Promise.resolve(tx as Transaction),
    );
    vi.spyOn(server, 'sendTransaction').mockImplementation((tx) => {
      const lands = BigInt((tx as Transaction).sequence) === used + 1n;
      if (lands) {
        used++;
        held += FAUCET_AMOUNT;
      }
      return Promise.resolve({ status: lands ? 'PENDING' : 'TRY_AGAIN_LATER' } as never);
    });
    vi.spyOn(server, 'getTransaction').mockResolvedValue({ status: 'SUCCESS' } as never);
    vi.spyOn(server, 'getLedgerEntries').mockImplementation(() =>
      Promise.resolve(accountAt(address, used, 100)),
    );
    return { held: () => held };
  }
  async function pay() {
    const sent = rpcFaucetChain(env).send(WALLET, FAUCET_AMOUNT);
    await vi.runAllTimersAsync();
    return sent;
  }

  it('pays a wallet once when it asked both servers at the same moment', async () => {
    const chain = ledger(WALLET);
    expect(await pay()).toBeUndefined();
    expect(chain.held()).toBe(FAUCET_AMOUNT);
  });

  it('tries again when the other server paid someone else', async () => {
    const chain = ledger(OTHER);
    expect(await pay()).toMatch(/^[0-9a-f]{64}$/);
    expect(chain.held()).toBe(FAUCET_AMOUNT);
  });
});

describe('runsWasm', () => {
  const HASH = env.config.accountWasmHash;
  const contract = (executable: xdr.ContractExecutable) =>
    xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: xdr.ExtensionPoint.fromXdrObject({ v: 0 }),
        contract: new Address(WALLET).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
        val: xdr.ScVal.scvContractInstance(
          new xdr.ScContractInstance({ executable, storage: null }),
        ),
      }),
    );

  it('accepts the pinned account WASM only', () => {
    expect(runsWasm(contract(xdr.ContractExecutable.contractExecutableWasm(HASH)), HASH)).toBe(
      true,
    );
    const other = xdr.ContractExecutable.contractExecutableWasm('00'.repeat(32));
    expect(runsWasm(contract(other), HASH)).toBe(false);
    const token = xdr.ContractExecutable.contractExecutableStellarAsset();
    expect(runsWasm(contract(token), HASH)).toBe(false);
  });
});
