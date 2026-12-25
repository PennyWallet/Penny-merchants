/**
 * Merchants env: boots with a valid env, refuses a bad one naming keys only, never echoes secrets.
 *
 * Roadmap: R4.02
 */
import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { EnvError, parseServerEnv } from './env.js';
import { createApp } from './server.js';
import { VALID } from '../test/test-env.js';

const failure = (env: Record<string, string | undefined>): EnvError => {
  try {
    parseServerEnv(env);
  } catch (e) {
    if (e instanceof EnvError) return e;
    throw e;
  }
  throw new Error('expected EnvError');
};

describe('merchants env', () => {
  it('parses a valid env with defaults', () => {
    const { PORT: _p, ...rest } = { ...VALID, PORT: undefined };
    const env = parseServerEnv({ ...rest, FACILITATOR_MAX_FEE_STROOPS: undefined });
    expect(env.port).toBe(8787);
    expect(env.facilitatorMaxFeeStroops).toBe(5_000_000);
    expect(env.config.network).toBe('stellar:testnet');
    expect(env.merchantSecrets.article).toBe(VALID['MERCHANT_ARTICLE_SECRET']);
  });

  it('refuses to boot with bad public and secret keys, naming every key', () => {
    const e = failure({
      ...VALID,
      NETWORK: 'stellar:pubnet',
      FAUCET_SECRET: 'not-a-seed',
      MERCHANT_AI_SECRET: Keypair.random().publicKey(),
    });
    expect(e.keys).toEqual(['FAUCET_SECRET', 'MERCHANT_AI_SECRET', 'NETWORK']);
  });

  it('reads the relay sponsor key, and boots without it (/relay off)', () => {
    expect(
      parseServerEnv({ ...VALID, RELAY_SPONSOR_SECRET: '' }).relaySponsorSecret,
    ).toBeUndefined();
    expect(parseServerEnv(VALID).relaySponsorSecret).toBe(VALID['RELAY_SPONSOR_SECRET']);
    expect(() => parseServerEnv({ ...VALID, RELAY_SPONSOR_SECRET: 'not-a-seed' })).toThrow(
      /RELAY_SPONSOR_SECRET/,
    );
  });

  it('boots without the MPP secret (route off), and refuses a short one', () => {
    expect(parseServerEnv({ ...VALID, MPP_SECRET_KEY: '' }).mppSecretKey).toBeUndefined();
    expect(parseServerEnv(VALID).mppSecretKey).toBe(VALID['MPP_SECRET_KEY']);
    expect(() => parseServerEnv({ ...VALID, MPP_SECRET_KEY: 'short' })).toThrow(/MPP_SECRET_KEY/);
  });

  it('boots without a relayer key (setup does not generate one; /relay stays off)', () => {
    expect(parseServerEnv({ ...VALID, RELAYER_API_KEY: '' }).relayerApiKey).toBeUndefined();
    expect(parseServerEnv(VALID).relayerApiKey).toBe('relayer-key-for-tests');
  });

  it('refuses a missing secret and never echoes secret values', () => {
    const { FACILITATOR_SECRET: _f, ...rest } = VALID;
    const leaked = VALID['MERCHANT_FILES_SECRET'] ?? '';
    const e = failure({ ...rest, MERCHANT_FILES_SECRET: `${leaked}x` });
    expect(e.keys).toEqual(['FACILITATOR_SECRET', 'MERCHANT_FILES_SECRET']);
    expect(e.message).not.toContain(leaked);
  });

  it('builds the app from a valid env', async () => {
    const app = createApp(parseServerEnv(VALID));
    const res = await app.request('/ping');
    expect(await res.json()).toEqual({ ok: true, network: 'stellar:testnet' });
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });
});
