/**
 * GET /health: every check passes on a healthy probe, and each one fails on its own with a named reason
 * while the others still report ok. A hung or throwing dependency fails only its own check.
 *
 * Roadmap: R4.08 · Req: M7
 */
import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { VALID } from '../../test/test-env.js';
import { parseServerEnv } from '../env.js';
import { createFacilitator } from '../facilitator.js';
import {
  healthRoutes,
  MIN_FACILITATOR_STROOPS,
  MIN_RELAY_SPONSOR_STROOPS,
  type HealthProbe,
} from './health.js';

const env = parseServerEnv(VALID);
const pk = (secret: string) => Keypair.fromSecret(secret).publicKey();
const FACILITATOR = pk(env.facilitatorSecret);
const FAUCET = pk(env.faucetSecret);
const FILES = pk(env.merchantSecrets.files);

function healthyProbe(): HealthProbe {
  return {
    rpcHealthy: () => Promise.resolve(true),
    xlmBalance: () => Promise.resolve(MIN_RELAY_SPONSOR_STROOPS),
    usdcBalance: () => Promise.resolve(200_000_000n),
  };
}

async function health(probe: HealthProbe, timeoutMs = 50) {
  const app = healthRoutes(env, { probe, facilitator: createFacilitator(env).client, timeoutMs });
  const res = await app.request('/health');
  const body = (await res.json()) as {
    ok: boolean;
    checks: Record<string, { status: string; reason?: string; detail?: Record<string, string> }>;
  };
  return { status: res.status, body };
}

const statuses = (checks: Record<string, { status: string }>) =>
  Object.fromEntries(Object.entries(checks).map(([k, v]) => [k, v.status]));

describe('GET /health', () => {
  it('all ok: 200, including the relay sponsor', async () => {
    const { status, body } = await health(healthyProbe());
    expect(status).toBe(200);
    expect(statuses(body.checks)).toEqual({
      rpc: 'ok',
      facilitator: 'ok',
      faucet: 'ok',
      trustlines: 'ok',
      relayer: 'ok',
    });
    expect(body.checks['relayer']?.detail?.['address']).toBe(pk(env.relaySponsorSecret ?? ''));
  });

  const cases: Array<[string, (p: HealthProbe) => HealthProbe, string, string]> = [
    ['rpc', (p) => ({ ...p, rpcHealthy: () => Promise.resolve(false) }), 'rpc', 'rpc_unhealthy'],
    [
      'facilitator account missing',
      (p) => ({ ...p, xlmBalance: () => Promise.resolve(undefined) }),
      'facilitator',
      'facilitator_account_missing',
    ],
    [
      'facilitator low XLM (min − 1)',
      (p) => ({ ...p, xlmBalance: () => Promise.resolve(MIN_FACILITATOR_STROOPS - 1n) }),
      'facilitator',
      'facilitator_low_xlm',
    ],
    [
      'faucet empty (2 USDC − 1)',
      (p) => ({
        ...p,
        usdcBalance: (a) => (a === FAUCET ? Promise.resolve(19_999_999n) : p.usdcBalance(a)),
      }),
      'faucet',
      'faucet_empty',
    ],
    [
      'faucet without trustline',
      (p) => ({
        ...p,
        usdcBalance: (a) => (a === FAUCET ? Promise.resolve(undefined) : p.usdcBalance(a)),
      }),
      'faucet',
      'faucet_no_trustline',
    ],
    [
      'a merchant without trustline',
      (p) => ({
        ...p,
        usdcBalance: (a) => (a === FILES ? Promise.resolve(undefined) : p.usdcBalance(a)),
      }),
      'trustlines',
      'merchant_trustline_missing',
    ],
  ];

  it.each(cases)(
    '%s fails alone with a named reason; 503',
    async (_name, breakIt, check, reason) => {
      const { status, body } = await health(breakIt(healthyProbe()));
      expect(status).toBe(503);
      expect(body.ok).toBe(false);
      expect(body.checks[check]).toMatchObject({ status: 'fail', reason });
      const others = Object.entries(body.checks).filter(([k]) => k !== check && k !== 'relayer');
      for (const [k, v] of others) expect(v.status, k).toBe('ok');
    },
  );

  it('names the merchant that lacks a trustline, and only public addresses', async () => {
    const p = healthyProbe();
    const { body } = await health({
      ...p,
      usdcBalance: (a) => (a === FILES ? Promise.resolve(undefined) : p.usdcBalance(a)),
    });
    expect(body.checks['trustlines']?.detail).toEqual({ merchants: 'files' });
    const text = JSON.stringify(body);
    expect(body.checks['facilitator']?.detail?.['address']).toBe(FACILITATOR);
    for (const secret of [
      env.facilitatorSecret,
      env.faucetSecret,
      env.merchantSecrets.files,
      env.relaySponsorSecret ?? '',
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toContain('relayer-key-for-tests');
  });

  it('a hung RPC times out its own check; a throwing one is unreachable; others still answer', async () => {
    const p = healthyProbe();
    const hung = await health({ ...p, rpcHealthy: () => new Promise<boolean>(() => undefined) });
    expect(hung.body.checks['rpc']).toMatchObject({ status: 'fail', reason: 'timeout' });
    expect(hung.body.checks['faucet']?.status).toBe('ok');
    const thrown = await health({ ...p, xlmBalance: () => Promise.reject(new Error('down')) });
    expect(thrown.body.checks['facilitator']).toMatchObject({
      status: 'fail',
      reason: 'unreachable',
    });
    expect(thrown.body.checks['rpc']?.status).toBe('ok');
  });

  it('relay sponsor below 20 XLM fails the relayer check alone', async () => {
    const sponsor = pk(env.relaySponsorSecret ?? '');
    const p = healthyProbe();
    const { status, body } = await health({
      ...p,
      xlmBalance: (a) =>
        a === sponsor ? Promise.resolve(MIN_RELAY_SPONSOR_STROOPS - 1n) : p.xlmBalance(a),
    });
    expect(status).toBe(503);
    expect(body.checks['relayer']).toMatchObject({
      status: 'fail',
      reason: 'relay_sponsor_low_xlm',
    });
    expect(body.checks['facilitator']?.status).toBe('ok');
  });

  it('skips the relayer check without a sponsor key, and stays healthy', async () => {
    const noKey = parseServerEnv({ ...VALID, RELAY_SPONSOR_SECRET: '' });
    const app = healthRoutes(noKey, {
      probe: healthyProbe(),
      facilitator: createFacilitator(noKey).client,
    });
    const body = (await (await app.request('/health')).json()) as {
      ok: boolean;
      checks: Record<string, { reason?: string }>;
    };
    expect(body.ok).toBe(true);
    expect(body.checks['relayer']?.reason).toBe('relay_sponsor_missing');
  });
});
