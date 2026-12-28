/**
 * POST /faucet {wallet}: sends 2 test USDC to a smart-account C-address, at most one claim per wallet
 * per 10 minutes (M5, W4, B13). Testnet only; no backend database (D6).
 * - The limit is checked twice: in memory (instant, this instance only) and against the faucet's own payments
 *   on-chain, which every serverless instance (Vercel, D25) sees (D29). If that read fails, memory still limits.
 * - A wallet that already holds 2 USDC or more is refused (on-chain too).
 * - Only a deployed Penny wallet is paid (the pinned account WASM), so made-up addresses can't drain it, and
 *   all wallets together get at most 30 claims an hour (D40).
 * - The claim is reserved BEFORE sending, so two concurrent requests for one wallet can't both pay;
 *   a failed send releases it.
 * - Sends run one at a time: they share the faucet account's sequence number. If another server uses that number
 *   first, the payment is built again; the first one can't land then. A wallet that asks two servers at once is
 *   still paid once (D49).
 * - A faucet running low first buys more test USDC with its own test XLM on the testnet DEX (D33), so it doesn't
 *   run dry while it holds XLM. If that fails it still pays from what is left.
 * - An empty faucet answers 503 `faucet_empty` with the faucet's public address, so someone can refill it.
 * - Only the PWA origin may call it from a browser (CORS).
 *
 * Roadmap: R4.06 · Req: M5, W4 · Design: ARCHITECTURE.md §7 (`faucetClaims`), §8.5, B13
 */
import {
  Address,
  Asset,
  Contract,
  Keypair,
  Operation,
  nativeToScVal,
  rpc,
  scValToNative,
  StrKey,
  TransactionBuilder,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { TESTNET_PASSPHRASE } from '@penny/core';
import { recentOperations } from '../account-activity.js';
import {
  describeError,
  retryWhenTaken,
  RPC_TIMEOUT_MS,
  submitAndWait,
  type SubmitStatus,
} from '../chain-calls.js';
import type { ServerEnv } from '../env.js';

/** 2 USDC in base units (7 decimals). */
export const FAUCET_AMOUNT = 20_000_000n;
export const CLAIM_INTERVAL_MS = 10 * 60 * 1000;
/** All wallets together, in any 60 minutes. Far above real use, and a day of it costs about 700 of its test XLM. */
export const CLAIMS_PER_HOUR = 30;
export const HOUR_MS = 60 * 60 * 1000;
/** Below this the faucet refills before paying, so at least one claim is always left afterwards. */
export const REFILL_BELOW = 2n * FAUCET_AMOUNT;
/** One refill: 50 claims. */
const REFILL_USDC = '100';
/** Most test XLM one refill may spend (about 48 on 2026-12-23): a bad price fails instead of draining the account. */
const REFILL_MAX_XLM = '500';

export interface FaucetPayment {
  to: string;
  /** When it was paid (ms). */
  at: number;
}

export interface FaucetChain {
  /** The faucet's public address (safe to show). */
  address: string;
  /** USDC the faucet holds, in base units. */
  balance(): Promise<bigint>;
  /** USDC a wallet (C-address) holds, in base units. */
  walletBalance(wallet: string): Promise<bigint>;
  /** Whether a Penny smart account is deployed at this address. */
  isPennyWallet(wallet: string): Promise<boolean>;
  /** The faucet's successful recent payments, newest first; covers at least the last hour. */
  recentPayments(): Promise<FaucetPayment[]>;
  /** Buys more test USDC with the faucet's own test XLM; rejects if it can't. */
  refill(): Promise<void>;
  /**
   * Sends `amount` USDC to `to`; resolves to the transaction hash once it succeeded, or to nothing if the wallet
   * holds that much by now because another server paid it first.
   */
  send(to: string, amount: bigint): Promise<string | undefined>;
}

export interface FaucetDeps {
  chain: FaucetChain;
  now?: () => number;
}

export function faucetRoutes(env: ServerEnv, deps: FaucetDeps): Hono {
  const now = deps.now ?? Date.now;
  const lastClaimAt = new Map<string, number>();
  let sentAt: number[] = []; // this instance's own payments; the chain shows them a few seconds late
  let queue: Promise<unknown> = Promise.resolve();
  const app = new Hono();
  app.use('/faucet', cors({ origin: env.config.pwaOrigin, allowMethods: ['POST'] }));

  app.post('/faucet', async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      body = undefined;
    }
    const wallet =
      typeof body === 'object' && body !== null && 'wallet' in body ? body.wallet : undefined;
    if (typeof wallet !== 'string' || !StrKey.isValidContract(wallet)) {
      return c.json(
        { error: 'invalid_wallet', message: 'Send {"wallet": "C…"}: a smart-account address.' },
        400,
      );
    }

    const t = now();
    const tooSoon = (last: number) => {
      const retryAfter = Math.ceil((last + CLAIM_INTERVAL_MS - t) / 1000);
      c.header('Retry-After', String(retryAfter));
      return c.json(
        {
          error: 'rate_limited',
          message: `This wallet already claimed. Try again in ${Math.ceil(retryAfter / 60)} min.`,
          retryAfterSeconds: retryAfter,
        },
        429,
      );
    };
    const hasFunds = () => {
      lastClaimAt.delete(wallet);
      return c.json(
        {
          error: 'has_funds',
          message:
            'This wallet still has test USDC. The faucet tops up wallets that hold less than 2 USDC.',
        },
        429,
      );
    };
    const last = lastClaimAt.get(wallet);
    if (last !== undefined && t - last < CLAIM_INTERVAL_MS) return tooSoon(last);
    lastClaimAt.set(wallet, t); // reserved before sending; released on failure

    let held: bigint;
    let deployed: boolean;
    let payments: FaucetPayment[];
    try {
      [held, deployed, payments] = await Promise.all([
        deps.chain.walletBalance(wallet),
        deps.chain.isPennyWallet(wallet),
        deps.chain.recentPayments().catch((): FaucetPayment[] => {
          console.warn('[faucet] on-chain history unreadable; limiting from memory only');
          return [];
        }),
      ]);
    } catch (err) {
      console.error(`[faucet] failed: ${describeError(err)}`);
      lastClaimAt.delete(wallet);
      return c.json(
        { error: 'send_failed', message: 'The faucet could not check this wallet. Try again.' },
        502,
      );
    }
    if (!deployed) {
      lastClaimAt.delete(wallet);
      return c.json(
        {
          error: 'unknown_wallet',
          message: 'No Penny wallet exists at this address on testnet. Create one first.',
        },
        403,
      );
    }
    if (held >= FAUCET_AMOUNT) return hasFunds();

    const paidAt = payments.find((p) => p.to === wallet)?.at;
    if (paidAt !== undefined && t - paidAt < CLAIM_INTERVAL_MS) {
      lastClaimAt.set(wallet, paidAt); // another instance paid it
      return tooSoon(paidAt);
    }

    const run = queue.then(async () => {
      // Checked in turn, so claims arriving together can't all fit under the limit.
      const inLastHour = (times: number[]) => times.filter((at) => t - at < HOUR_MS);
      sentAt = inLastHour(sentAt);
      const paid = inLastHour(payments.map((p) => p.at));
      // The two lists overlap, so the longer one counts; the chain also knows other instances' payments.
      const used = (paid.length > sentAt.length ? paid : sentAt).toSorted((a, b) => b - a);
      const blocking = used[CLAIMS_PER_HOUR - 1];
      if (blocking !== undefined) return { busyUntil: blocking + HOUR_MS };
      let balance = await deps.chain.balance();
      if (balance < REFILL_BELOW) {
        try {
          await deps.chain.refill();
        } catch {
          console.warn('[faucet] refill failed; paying from what is left');
        }
        // Read again even after a failure: another instance may have refilled it.
        balance = await deps.chain.balance();
      }
      if (balance < FAUCET_AMOUNT) return { empty: true };
      const tx = await deps.chain.send(wallet, FAUCET_AMOUNT);
      if (tx === undefined) return { funded: true };
      sentAt.push(t);
      return { tx };
    });
    queue = run.catch(() => undefined);
    try {
      const result = await run;
      if ('busyUntil' in result) {
        lastClaimAt.delete(wallet);
        const retryAfter = Math.ceil((result.busyUntil - t) / 1000);
        c.header('Retry-After', String(retryAfter));
        return c.json(
          {
            error: 'faucet_busy',
            message: `The test faucet has paid its limit for this hour. Try again in ${Math.ceil(retryAfter / 60)} min.`,
            retryAfterSeconds: retryAfter,
          },
          429,
        );
      }
      if ('empty' in result) {
        lastClaimAt.delete(wallet);
        return c.json(
          {
            error: 'faucet_empty',
            message: `The test faucet is out of USDC. Send testnet USDC to ${deps.chain.address}, or try later.`,
            faucet: deps.chain.address,
          },
          503,
        );
      }
      if ('funded' in result) return hasFunds();
      return c.json({ ok: true, amount: FAUCET_AMOUNT.toString(), tx: result.tx });
    } catch (err) {
      console.error(`[faucet] failed: ${describeError(err)}`);
      lastClaimAt.delete(wallet);
      return c.json(
        { error: 'send_failed', message: 'The faucet could not send right now. Try again.' },
        502,
      );
    }
  });
  return app;
}

const contractInstanceKey = (contract: string): xdr.LedgerKey =>
  new Contract(contract).getFootprint();

/** Whether a contract's ledger entry says it runs this WASM (hex hash). */
export function runsWasm(data: xdr.LedgerEntryData, wasmHash: string): boolean {
  if (data.type !== 'contractData' || data.value.val.type !== 'scvContractInstance') return false;
  const { executable } = data.value.val.value;
  return (
    executable.type === 'contractExecutableWasm' &&
    Buffer.from(executable.toXdrObject().wasmHash).toString('hex') === wasmHash
  );
}

/** The real faucet: the USDC contract's `transfer` from the faucet's G-address (a C-address can't receive a classic payment). */
export function rpcFaucetChain(env: ServerEnv): FaucetChain {
  const { config } = env;
  const server = new rpc.Server(config.rpcUrl, { timeout: RPC_TIMEOUT_MS });
  const keypair = Keypair.fromSecret(env.faucetSecret);
  const usdc = new Asset('USDC', config.usdcIssuer);
  const contract = new Contract(config.usdcSac);
  const submit = (tx: Transaction) => {
    tx.sign(keypair);
    return submitAndWait(server, tx);
  };
  const landed = ({ hash, status }: { hash: string; status: SubmitStatus }): string => {
    if (status !== 'success') throw new Error(`faucet transaction ${status}`);
    return hash;
  };
  async function walletBalance(wallet: string): Promise<bigint> {
    // Read-only simulation of the USDC contract's balance(); nothing is signed or submitted.
    const account = await server.getAccount(keypair.publicKey());
    const tx = new TransactionBuilder(account, {
      fee: '100',
      networkPassphrase: TESTNET_PASSPHRASE,
    })
      .addOperation(contract.call('balance', new Address(wallet).toScVal()))
      .setTimeout(30)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || sim.result === undefined) {
      throw new Error('balance read failed');
    }
    const value: unknown = scValToNative(sim.result.retval);
    if (typeof value !== 'bigint') throw new Error('unexpected balance value');
    return value;
  }
  return {
    address: keypair.publicKey(),
    async balance() {
      const key = xdr.LedgerKey.trustline(
        new xdr.LedgerKeyTrustLine({
          accountId: keypair.xdrAccountId(),
          asset: usdc.toTrustLineXDRObject(),
        }),
      );
      const data = (await server.getLedgerEntries(key)).entries[0]?.val;
      return data?.type === 'trustline' ? data.trustLine.balance : 0n;
    },
    walletBalance,
    async isPennyWallet(wallet) {
      const key = contractInstanceKey(wallet);
      // A wallet made seconds ago may not have reached every RPC server yet, so look a few times.
      for (let attempt = 1; ; attempt++) {
        const data = (await server.getLedgerEntries(key)).entries[0]?.val;
        if (data !== undefined) return runsWasm(data, config.accountWasmHash);
        if (attempt === 4) return false;
        await new Promise((r) => setTimeout(r, 1_000));
      }
    },
    async recentPayments() {
      // 200 is Horizon's page limit; at 30 claims an hour it reaches back well over an hour.
      const ops = await recentOperations(config.horizonUrl, keypair.publicKey(), 200);
      return ops.flatMap((op) => (op.successful ? op.paid.map((to) => ({ to, at: op.at })) : []));
    },
    async refill() {
      const account = await server.getAccount(keypair.publicKey());
      const tx = new TransactionBuilder(account, {
        fee: '100000',
        networkPassphrase: TESTNET_PASSPHRASE,
      })
        .addOperation(
          Operation.pathPaymentStrictReceive({
            sendAsset: Asset.native(),
            sendMax: REFILL_MAX_XLM,
            destination: keypair.publicKey(),
            destAsset: usdc,
            destAmount: REFILL_USDC,
            path: [],
          }),
        )
        .setTimeout(60)
        .build();
      // Once only: if another server used the number first, it was most likely refilling too.
      landed(await submit(tx));
    },
    async send(to, amount) {
      let funded = false;
      const result = await retryWhenTaken(async () => {
        const account = await server.getAccount(keypair.publicKey());
        // After the account's number, never before: another server's payment to this wallet either shows here or
        // used that same number, so the two can't both land.
        funded = (await walletBalance(to)) >= amount;
        if (funded) return { hash: '', status: 'rejected' as const };
        const tx = new TransactionBuilder(account, {
          fee: '100000',
          networkPassphrase: TESTNET_PASSPHRASE,
        })
          .addOperation(
            contract.call(
              'transfer',
              new Address(keypair.publicKey()).toScVal(),
              new Address(to).toScVal(),
              nativeToScVal(amount, { type: 'i128' }),
            ),
          )
          .setTimeout(60)
          .build();
        return submit(await server.prepareTransaction(tx));
      });
      return funded ? undefined : landed(result);
    },
  };
}
