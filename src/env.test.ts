/**
 * Merchants env: boots with a valid env, refuses a bad one naming keys only, never echoes secrets.
 *
 * Roadmap: R4.02
 */
import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { EnvError, parseServerEnv } from './env.js';
import { createApp } from './server.js';

const secret = () => Keypair.random().secret();
const VALID: Record<string, string> = {
  NETWORK: 'stellar:testnet',
  RPC_URL: 'https://soroban-testnet.stellar.org',
  USDC_SAC: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  USDC_ISSUER: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  ACCOUNT_WASM_HASH: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
  WEBAUTHN_VERIFIER: 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F',
  ED25519_VERIFIER: 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4',
  SPENDING_LIMIT_POLICY: 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
  SITE_BUDGET_POLICY: '',
  RELAYER_URL: 'http://localhost:8787/relay',
  PWA_ORIGIN: 'http://localhost:5173',
  MERCHANTS_ORIGIN: 'http://localhost:8787',
  EXTENSION_ID: '',
  FACILITATOR_SECRET: secret(),
  FACILITATOR_MAX_FEE_STROOPS: '5000000',
  RELAYER_API_KEY: 'relayer-key-for-tests',
  FAUCET_SECRET: secret(),
  MERCHANT_ARTICLE_SECRET: secret(),
  MERCHANT_AI_SECRET: secret(),
  MERCHANT_FILES_SECRET: secret(),
};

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
