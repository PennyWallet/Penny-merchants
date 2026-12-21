/**
 * GET /health: names which external dependency is down (M7, B12). Every check runs on its own, with a
 * timeout, so one failure never hides another; each failure carries a named `reason`.
 * - `rpc`: Soroban RPC reports healthy.
 * - `facilitator`: supports stellar:testnet, and its fee account exists with enough XLM to pay settles.
 * - `faucet`: holds at least one claim (2 USDC).
 * - `trustlines`: every merchant G-address has a USDC trustline (else settlement fails).
 * - `relayer`: /relay's sponsor account (D24) exists with enough XLM; `skipped` when no sponsor is set.
 * 200 when every non-skipped check is ok, else 503. Only public addresses appear in the body.
 *
 * Roadmap: R4.08, R4.07 · Req: M7 · Design: ARCHITECTURE.md §8.5, B12
 */
import type { FacilitatorClient } from '@x402/core/server';
import { Asset, Keypair, rpc, xdr } from '@stellar/stellar-sdk';
import { Hono } from 'hono';
import type { ServerEnv } from '../env.js';
import { FAUCET_AMOUNT } from './faucet.js';

/** 5 XLM: a smart-account settle has cost up to 0.38 XLM (spike V1), so this covers a demo day. */
export const MIN_FACILITATOR_STROOPS = 50_000_000n;
/** 20 XLM: ten relayed transactions at the relay's fee ceiling. */
export const MIN_RELAY_SPONSOR_STROOPS = 200_000_000n;
const CHECK_TIMEOUT_MS = 8_000;

export interface HealthProbe {
  rpcHealthy(): Promise<boolean>;
  /** Native balance in stroops; undefined when the account does not exist. */
  xlmBalance(address: string): Promise<bigint | undefined>;
  /** USDC balance in base units; undefined when there is no USDC trustline. */
  usdcBalance(address: string): Promise<bigint | undefined>;
}

export type CheckStatus = 'ok' | 'fail' | 'skipped';
export interface CheckResult {
  status: CheckStatus;
  reason?: string;
  detail?: Record<string, string>;
}

const ok = (detail?: Record<string, string>): CheckResult =>
  detail === undefined ? { status: 'ok' } : { status: 'ok', detail };
const fail = (reason: string, detail?: Record<string, string>): CheckResult =>
  detail === undefined ? { status: 'fail', reason } : { status: 'fail', reason, detail };

async function guarded(check: () => Promise<CheckResult>, timeoutMs: number): Promise<CheckResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<CheckResult>((resolve) => {
    timer = setTimeout(() => resolve(fail('timeout')), timeoutMs);
  });
  try {
    return await Promise.race([check().catch(() => fail('unreachable')), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function healthRoutes(
  env: ServerEnv,
  deps: { probe: HealthProbe; facilitator: FacilitatorClient; timeoutMs?: number },
): Hono {
  const { probe, facilitator } = deps;
  const facilitatorAddress = Keypair.fromSecret(env.facilitatorSecret).publicKey();
  const faucetAddress = Keypair.fromSecret(env.faucetSecret).publicKey();
  const merchants: Record<string, string> = {
    article: Keypair.fromSecret(env.merchantSecrets.article).publicKey(),
    ai: Keypair.fromSecret(env.merchantSecrets.ai).publicKey(),
    files: Keypair.fromSecret(env.merchantSecrets.files).publicKey(),
  };

  const checks: Record<string, () => Promise<CheckResult>> = {
    rpc: async () => ((await probe.rpcHealthy()) ? ok() : fail('rpc_unhealthy')),
    facilitator: async () => {
      const supported = await facilitator.getSupported();
      if (!supported.kinds.some((k) => k.network === env.config.network)) {
        return fail('facilitator_network_unsupported');
      }
      const xlm = await probe.xlmBalance(facilitatorAddress);
      if (xlm === undefined)
        return fail('facilitator_account_missing', { address: facilitatorAddress });
      if (xlm < MIN_FACILITATOR_STROOPS) {
        return fail('facilitator_low_xlm', {
          address: facilitatorAddress,
          stroops: xlm.toString(),
        });
      }
      return ok({ address: facilitatorAddress });
    },
    faucet: async () => {
      const usdc = await probe.usdcBalance(faucetAddress);
      if (usdc === undefined) return fail('faucet_no_trustline', { address: faucetAddress });
      if (usdc < FAUCET_AMOUNT) {
        return fail('faucet_empty', { address: faucetAddress, balance: usdc.toString() });
      }
      return ok({ address: faucetAddress, balance: usdc.toString() });
    },
    trustlines: async () => {
      const missing: string[] = [];
      for (const [name, address] of Object.entries(merchants)) {
        if ((await probe.usdcBalance(address)) === undefined) missing.push(name);
      }
      return missing.length === 0
        ? ok()
        : fail('merchant_trustline_missing', { merchants: missing.join(',') });
    },
    relayer: async () => {
      if (env.relaySponsorSecret === undefined) {
        return { status: 'skipped', reason: 'relay_sponsor_missing' };
      }
      const address = Keypair.fromSecret(env.relaySponsorSecret).publicKey();
      const xlm = await probe.xlmBalance(address);
      if (xlm === undefined) return fail('relay_sponsor_account_missing', { address });
      if (xlm < MIN_RELAY_SPONSOR_STROOPS) {
        return fail('relay_sponsor_low_xlm', { address, stroops: xlm.toString() });
      }
      return ok({ address });
    },
  };

  const app = new Hono();
  app.get('/health', async (c) => {
    const names = Object.keys(checks);
    const results = await Promise.all(
      names.map((n) => {
        const check = checks[n];
        return check === undefined
          ? Promise.resolve(fail('unknown_check'))
          : guarded(check, deps.timeoutMs ?? CHECK_TIMEOUT_MS);
      }),
    );
    const body: Record<string, CheckResult> = {};
    names.forEach((n, i) => {
      const r = results[i];
      if (r !== undefined) body[n] = r;
    });
    const healthy = Object.values(body).every((r) => r.status !== 'fail');
    c.header('Cache-Control', 'no-store');
    return c.json({ ok: healthy, network: env.config.network, checks: body }, healthy ? 200 : 503);
  });
  return app;
}

/** The real probe: Soroban RPC ledger entries only (Horizon timed out during the spike). */
export function rpcHealthProbe(env: ServerEnv): HealthProbe {
  const server = new rpc.Server(env.config.rpcUrl);
  const usdc = new Asset('USDC', env.config.usdcIssuer);
  return {
    async rpcHealthy() {
      return (await server.getHealth()).status === 'healthy';
    },
    async xlmBalance(address) {
      const key = xdr.LedgerKey.account(
        new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrAccountId() }),
      );
      const data = (await server.getLedgerEntries(key)).entries[0]?.val;
      return data?.type === 'account' ? data.account.balance : undefined;
    },
    async usdcBalance(address) {
      const key = xdr.LedgerKey.trustline(
        new xdr.LedgerKeyTrustLine({
          accountId: Keypair.fromPublicKey(address).xdrAccountId(),
          asset: usdc.toTrustLineXDRObject(),
        }),
      );
      const data = (await server.getLedgerEntries(key)).entries[0]?.val;
      return data?.type === 'trustline' ? data.trustLine.balance : undefined;
    },
  };
}
