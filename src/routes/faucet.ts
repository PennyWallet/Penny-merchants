/**
 * POST /faucet {wallet}: sends 2 test USDC to a smart-account C-address, at most one claim per wallet
 * per 10 minutes (M5, W4, B13). Testnet only; claims live in memory (no backend database, D6).
 * - A wallet that already holds 2 USDC or more is refused. This check reads the chain, so it still holds when
 *   a serverless host (Vercel, D25) forgets the in-memory claims between instances.
 * - The claim is reserved BEFORE sending, so two concurrent requests for one wallet can't both pay;
 *   a failed send releases it.
 * - Sends run one at a time: they share the faucet account's sequence number.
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
  nativeToScVal,
  rpc,
  scValToNative,
  StrKey,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { TESTNET_PASSPHRASE } from '@penny/core';
import type { ServerEnv } from '../env.js';

/** 2 USDC in base units (7 decimals). */
export const FAUCET_AMOUNT = 20_000_000n;
export const CLAIM_INTERVAL_MS = 10 * 60 * 1000;

export interface FaucetChain {
  /** The faucet's public address (safe to show). */
  address: string;
  /** USDC the faucet holds, in base units. */
  balance(): Promise<bigint>;
  /** USDC a wallet (C-address) holds, in base units. */
  walletBalance(wallet: string): Promise<bigint>;
  /** Sends `amount` USDC to `to`; resolves to the transaction hash once it succeeded. */
  send(to: string, amount: bigint): Promise<string>;
}

export interface FaucetDeps {
  chain: FaucetChain;
  now?: () => number;
}

export function faucetRoutes(env: ServerEnv, deps: FaucetDeps): Hono {
  const now = deps.now ?? Date.now;
  const lastClaimAt = new Map<string, number>();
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
    const last = lastClaimAt.get(wallet);
    if (last !== undefined && t - last < CLAIM_INTERVAL_MS) {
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
    }
    lastClaimAt.set(wallet, t); // reserved before sending; released on failure

    let held: bigint;
    try {
      held = await deps.chain.walletBalance(wallet);
    } catch {
      lastClaimAt.delete(wallet);
      return c.json(
        { error: 'send_failed', message: 'The faucet could not check this wallet. Try again.' },
        502,
      );
    }
    if (held >= FAUCET_AMOUNT) {
      lastClaimAt.delete(wallet);
      return c.json(
        {
          error: 'has_funds',
          message:
            'This wallet still has test USDC. The faucet tops up wallets that hold less than 2 USDC.',
        },
        429,
      );
    }

    const run = queue.then(async () => {
      if ((await deps.chain.balance()) < FAUCET_AMOUNT) return { empty: true as const };
      return { empty: false as const, tx: await deps.chain.send(wallet, FAUCET_AMOUNT) };
    });
    queue = run.catch(() => undefined);
    try {
      const result = await run;
      if (result.empty) {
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
      return c.json({ ok: true, amount: FAUCET_AMOUNT.toString(), tx: result.tx });
    } catch {
      lastClaimAt.delete(wallet);
      return c.json(
        { error: 'send_failed', message: 'The faucet could not send right now. Try again.' },
        502,
      );
    }
  });
  return app;
}

/** The real faucet: the USDC contract's `transfer` from the faucet's G-address (a C-address can't receive a classic payment). */
export function rpcFaucetChain(env: ServerEnv): FaucetChain {
  const { config } = env;
  const server = new rpc.Server(config.rpcUrl);
  const keypair = Keypair.fromSecret(env.faucetSecret);
  const usdc = new Asset('USDC', config.usdcIssuer);
  const contract = new Contract(config.usdcSac);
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
    async walletBalance(wallet) {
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
    },
    async send(to, amount) {
      const account = await server.getAccount(keypair.publicKey());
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
      const prepared = await server.prepareTransaction(tx);
      prepared.sign(keypair);
      const sent = await server.sendTransaction(prepared);
      if (sent.status === 'ERROR') throw new Error('faucet send rejected');
      const final = await server.pollTransaction(sent.hash, { attempts: 30 });
      if (final.status !== 'SUCCESS') throw new Error(`faucet send ${final.status}`);
      return sent.hash;
    },
  };
}
