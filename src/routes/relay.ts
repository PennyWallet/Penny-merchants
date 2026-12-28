/**
 * POST /relay: our own fee sponsor for smart-account operations (Decision.md D24, like D23's facilitator).
 * smart-account-kit posts `{func, auth}` here (wallet deploys and passkey-signed admin changes); we make the
 * sponsor account the transaction source, simulate with the caller's signed auth entries, sign and submit,
 * and answer in the OZ Channels shape the kit reads (`{success, data: {hash, status}}` or `{success:false,
 * error, data: {code}}`). The user never pays fees (ARCHITECTURE.md rule 7); the sponsor key never leaves
 * this process.
 *
 * Abuse limits (it pays for whatever it relays):
 * - only two host functions: deploy the configured account WASM, or call a contract running that WASM;
 * - every auth entry must be signed by its own address: the sponsor pays fees and must never authorize anything;
 * - the `{xdr}` mode (fee-bumping arbitrary signed transactions) is refused;
 * - a fee ceiling per transaction, one submission at a time, and a global rate limit, counted in memory and
 *   from the sponsor's on-chain history, which every serverless instance shares (D29);
 * - on the live site, a lower limit per visitor, so one visitor can't use up everyone's (D43);
 * - CORS: the PWA origin only.
 *
 * After adding a device limited to approved sellers it also pays that device's storage rent ahead, so standard
 * shops don't refuse its payments as too dear (prepaid-storage.ts, D48).
 *
 * Roadmap: R4.07, R9.78 · Req: W1 · Design: ARCHITECTURE.md §8.5, Decision.md D24
 */
import { TESTNET_PASSPHRASE } from '@penny/core';
import {
  Address,
  Keypair,
  Operation,
  rpc,
  SorobanDataBuilder,
  TransactionBuilder,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk';
import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import { recentOperations } from '../account-activity.js';
import { describeError, retryWhenTaken, RPC_TIMEOUT_MS, submitAndWait } from '../chain-calls.js';
import type { ServerEnv } from '../env.js';
import { PREPAID_LEDGERS, storageToPrepay } from '../prepaid-storage.js';
import { visitorLimit, type VisitorOf } from '../visitor-limit.js';

/** 2 XLM. Measured on testnet: deploy 0.087 XLM, add a device rule 0.306 XLM (spike notes, R4.07). */
export const RELAY_MAX_FEE_STROOPS = 20_000_000;
export const RELAY_WINDOW_MS = 60_000;
export const RELAY_MAX_PER_WINDOW = 20;
/** Half of everyone's share. Setting up a wallet takes 2 or 3; a full test run, about 10 in 4 minutes. */
export const RELAY_MAX_PER_VISITOR = 10;
/** How long an answer waits for the storage rent. It takes about 5 s; the live site cuts a request off at 60. */
const PAY_AHEAD_WAIT_MS = 15_000;
const MAX_AUTH_ENTRIES = 8;
const MAX_BODY_CHARS = 64_000;

export type RelayErrorCode =
  | 'INVALID_PARAMS'
  | 'INVALID_XDR'
  | 'UNSUPPORTED_FUNCTION'
  | 'POOL_CAPACITY'
  | 'SIMULATION_FAILED'
  | 'FEE_LIMIT_EXCEEDED'
  | 'ONCHAIN_FAILED'
  | 'RELAYER_UNAVAILABLE';

export class RelayError extends Error {
  constructor(
    readonly code: RelayErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'RelayError';
  }
}

export interface RelayChain {
  /** WASM hash (hex) a deployed contract runs, or undefined if it isn't a WASM contract or doesn't exist. */
  wasmHashOf(contractId: string): Promise<string | undefined>;
  /** How many transactions the sponsor paid for since `since` (ms), whichever server instance sent them. */
  sentSince(since: number): Promise<number>;
  /**
   * Sponsors and submits one invokeHostFunction; resolves once it is final. Throws RelayError.
   * `touched`: the storage it read or wrote.
   */
  submit(
    func: xdr.HostFunction,
    auth: xdr.SorobanAuthorizationEntry[],
  ): Promise<{ hash: string; touched?: xdr.LedgerKey[] }>;
  /** Renews storage for `PREPAID_LEDGERS`, skipping entries that don't exist. Resolves once it is final. */
  prepay(keys: xdr.LedgerKey[]): Promise<void>;
}

export interface RelayDeps {
  chain: RelayChain;
  visitorOf?: VisitorOf | undefined;
  now?: () => number;
  payAheadWaitMs?: number;
}

const bodySchema = z.union([
  z
    .object({ func: z.string().min(1), auth: z.array(z.string().min(1)).max(MAX_AUTH_ENTRIES) })
    .strict(),
  z.object({ xdr: z.string().min(1) }).strict(),
]);

const hex = (bytes: { toXdrObject(): Uint8Array }): string =>
  Buffer.from(bytes.toXdrObject()).toString('hex');

/** Only the account WASM's deploys and calls into contracts that run it. */
export async function checkHostFunction(
  func: xdr.HostFunction,
  accountWasmHash: string,
  chain: Pick<RelayChain, 'wasmHashOf'>,
): Promise<void> {
  if (func.type === 'hostFunctionTypeCreateContractV2') {
    const exe = func.createContractV2.executable;
    if (exe.type !== 'contractExecutableWasm' || hex(exe.wasmHash) !== accountWasmHash) {
      throw new RelayError('UNSUPPORTED_FUNCTION', 'Only Penny smart-account deploys are relayed');
    }
    return;
  }
  if (func.type === 'hostFunctionTypeInvokeContract') {
    const target = Address.fromScAddress(func.invokeContract.contractAddress).toString();
    if (!target.startsWith('C') || (await chain.wasmHashOf(target)) !== accountWasmHash) {
      throw new RelayError(
        'UNSUPPORTED_FUNCTION',
        'Only calls to Penny smart accounts are relayed',
      );
    }
    return;
  }
  throw new RelayError('UNSUPPORTED_FUNCTION', 'Unsupported host function');
}

const SIGNED_CREDENTIALS: ReadonlySet<string> = new Set([
  'sorobanCredentialsAddress',
  'sorobanCredentialsAddressV2',
  'sorobanCredentialsAddressWithDelegates',
]);

/**
 * The sponsor is the transaction source, so a "source account" entry would spend the sponsor's own authority.
 * An empty list is refused too: the SDK would fill it with whatever entries the simulation returns.
 */
export function checkAuth(auth: readonly xdr.SorobanAuthorizationEntry[]): void {
  if (auth.length === 0 || !auth.every((a) => SIGNED_CREDENTIALS.has(a.credentials.type))) {
    throw new RelayError('INVALID_PARAMS', 'Every auth entry must be signed by its own address');
  }
}

function decode(b64: string, what: 'func' | 'auth') {
  try {
    return what === 'func'
      ? xdr.HostFunction.fromXDR(b64, 'base64')
      : xdr.SorobanAuthorizationEntry.fromXDR(b64, 'base64');
  } catch {
    throw new RelayError('INVALID_XDR', `Malformed ${what} XDR`);
  }
}

const STATUS: Record<RelayErrorCode, 400 | 429 | 502 | 503> = {
  INVALID_PARAMS: 400,
  INVALID_XDR: 400,
  UNSUPPORTED_FUNCTION: 400,
  SIMULATION_FAILED: 400,
  FEE_LIMIT_EXCEEDED: 400,
  ONCHAIN_FAILED: 502,
  POOL_CAPACITY: 429,
  RELAYER_UNAVAILABLE: 503,
};

/** Pays a new device's storage rent ahead, if it needs that. Never rejects: without it, payments only cost more. */
async function payAhead(
  chain: RelayChain,
  env: ServerEnv,
  func: xdr.HostFunction,
  touched: readonly xdr.LedgerKey[],
): Promise<void> {
  const keys = storageToPrepay(func, touched, env.config);
  if (keys.length === 0) return;
  try {
    await chain.prepay(keys);
  } catch (e) {
    console.warn(`[relay] storage not paid ahead: ${describeError(e)}`);
  }
}

/** Resolves once `work` is over, or after `ms`. */
async function atMost(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)));
  await Promise.race([work, late]);
  clearTimeout(timer);
}

export function relayRoutes(env: ServerEnv, deps: RelayDeps | undefined): Hono {
  const now = deps?.now ?? (() => Date.now());
  const app = new Hono();
  let queue: Promise<unknown> = Promise.resolve();
  let window: number[] = [];
  const visitorAllowed = visitorLimit({
    max: RELAY_MAX_PER_VISITOR,
    windowMs: RELAY_WINDOW_MS,
    now,
  });
  const tooMany = (c: Context) => {
    c.header('Retry-After', String(Math.ceil(RELAY_WINDOW_MS / 1000)));
    return new RelayError('POOL_CAPACITY', 'Too many relayed transactions; try again in a minute');
  };

  app.use('/relay', cors({ origin: env.config.pwaOrigin, allowMethods: ['POST'] }));
  app.post('/relay', async (c) => {
    const reply = (code: RelayErrorCode, error: string) =>
      c.json({ success: false, error, data: { code } }, STATUS[code]);
    try {
      if (deps === undefined) {
        throw new RelayError('RELAYER_UNAVAILABLE', 'Fee sponsoring is off: run `pnpm run setup`');
      }
      const raw = await c.req.text();
      if (raw.length > MAX_BODY_CHARS) throw new RelayError('INVALID_PARAMS', 'Body too large');
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        throw new RelayError('INVALID_PARAMS', 'Body must be JSON');
      }
      const parsed = bodySchema.safeParse(json);
      if (!parsed.success) throw new RelayError('INVALID_PARAMS', 'Expected {func, auth}');
      if ('xdr' in parsed.data) {
        throw new RelayError(
          'INVALID_PARAMS',
          'Only {func, auth} is relayed, not signed transactions',
        );
      }
      const func = decode(parsed.data.func, 'func') as xdr.HostFunction;
      const auth = parsed.data.auth.map((a) => decode(a, 'auth') as xdr.SorobanAuthorizationEntry);
      checkAuth(auth);
      if (!visitorAllowed(deps.visitorOf?.(c.req.raw))) throw tooMany(c);
      await checkHostFunction(func, env.config.accountWasmHash, deps.chain);

      // If the history can't be read, the in-memory count still limits this instance.
      const onChain = await deps.chain.sentSince(now() - RELAY_WINDOW_MS).catch(() => {
        console.warn('[relay] on-chain history unreadable; limiting from memory only');
        return 0;
      });
      const t = now();
      window = window.filter((at) => t - at < RELAY_WINDOW_MS);
      if (Math.max(window.length, onChain) >= RELAY_MAX_PER_WINDOW) {
        throw tooMany(c);
      }
      window.push(t);

      // One at a time: the sponsor is a single account, so parallel submits would race its sequence number.
      // Other servers can still race it; `retryWhenTaken` handles that (D49).
      const sent = queue.then(() => deps.chain.submit(func, auth));
      const settled = sent.then((done) => payAhead(deps.chain, env, func, done.touched ?? []));
      queue = settled.catch(() => undefined);
      const { hash } = await sent;
      // The change is on-chain by now, so a slow network must not turn its answer into a timeout.
      await atMost(deps.payAheadWaitMs ?? PAY_AHEAD_WAIT_MS, settled);
      return c.json({ success: true, data: { hash, status: 'confirmed' }, error: null });
    } catch (err) {
      if (err instanceof RelayError) return reply(err.code, err.message);
      console.error(`[relay] failed: ${describeError(err)}`);
      return reply('RELAYER_UNAVAILABLE', 'Relay failed');
    }
  });
  return app;
}

/** The storage a prepared transaction declares it reads or writes. */
function touchedBy(tx: Transaction): xdr.LedgerKey[] {
  const envelope = tx.toEnvelope();
  const ext = envelope.type === 'envelopeTypeTx' ? envelope.v1.tx.ext : undefined;
  if (ext === undefined || !('sorobanData' in ext)) return [];
  const { readOnly, readWrite } = ext.sorobanData.resources.footprint;
  return [...readOnly, ...readWrite];
}

/** The real chain: Soroban RPC with the sponsor account as source and fee payer. */
export function rpcRelayChain(env: ServerEnv, sponsorSecret: string): RelayChain {
  const server = new rpc.Server(env.config.rpcUrl, { timeout: RPC_TIMEOUT_MS });
  const sponsor = Keypair.fromSecret(sponsorSecret);

  /** One transaction with the sponsor as source and fee payer, under the fee ceiling. */
  async function sponsorTx(
    build: (b: TransactionBuilder) => TransactionBuilder,
  ): Promise<{ hash: string; tx: Transaction }> {
    const { hash, status, tx } = await retryWhenTaken(async () => {
      const account = await server.getAccount(sponsor.publicKey());
      const draft = build(
        new TransactionBuilder(account, { fee: '100', networkPassphrase: TESTNET_PASSPHRASE }),
      )
        .setTimeout(60)
        .build();
      const sim = await server.simulateTransaction(draft);
      if (rpc.Api.isSimulationError(sim)) {
        throw new RelayError('SIMULATION_FAILED', 'Simulation failed');
      }
      const tx = rpc.assembleTransaction(draft, sim).build();
      if (Number(tx.fee) > RELAY_MAX_FEE_STROOPS) {
        throw new RelayError('FEE_LIMIT_EXCEEDED', 'Fee above the relay ceiling');
      }
      tx.sign(sponsor);
      return { ...(await submitAndWait(server, tx)), tx };
    });
    if (status === 'unknown') {
      throw new RelayError(
        'ONCHAIN_FAILED',
        'No answer from the network yet. It may still go through, so check before you try again',
      );
    }
    if (status === 'taken') {
      throw new RelayError(
        'POOL_CAPACITY',
        'Too many people at once, and nothing was changed. Try again in a minute',
      );
    }
    if (status !== 'success') throw new RelayError('ONCHAIN_FAILED', `Transaction ${status}`);
    return { hash, tx };
  }

  return {
    async wasmHashOf(contractId) {
      try {
        const entry = await server.getContractData(
          contractId,
          xdr.ScVal.scvLedgerKeyContractInstance(),
          rpc.Durability.Persistent,
        );
        const data = entry.val;
        if (data.type !== 'contractData') return undefined;
        const val = data.contractData.val;
        if (val.type !== 'scvContractInstance') return undefined;
        const exe = val.instance.executable;
        return exe.type === 'contractExecutableWasm' ? hex(exe.wasmHash) : undefined;
      } catch (e) {
        // Only the SDK's not-found answer means "no such contract"; an RPC outage must not refuse a real wallet.
        if (typeof e === 'object' && e !== null && 'code' in e && e.code === 404) return undefined;
        throw new RelayError('RELAYER_UNAVAILABLE', "The testnet RPC didn't answer");
      }
    },
    async sentSince(since) {
      const ops = await recentOperations(
        env.config.horizonUrl,
        sponsor.publicKey(),
        RELAY_MAX_PER_WINDOW,
      );
      return ops.filter((op) => op.at > since).length;
    },
    async submit(func, auth) {
      const { hash, tx } = await sponsorTx((b) =>
        b.addOperation(Operation.invokeHostFunction({ func, auth })),
      );
      return { hash, touched: touchedBy(tx) };
    },
    async prepay(keys) {
      const { entries } = await server.getLedgerEntries(...keys);
      const footprint = new SorobanDataBuilder().setReadOnly(entries.map((e) => e.key)).build();
      await sponsorTx((b) =>
        b
          .setSorobanData(footprint)
          .addOperation(Operation.extendFootprintTtl({ extendTo: PREPAID_LEDGERS })),
      );
    },
  };
}
