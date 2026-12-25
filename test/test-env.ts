/**
 * A valid merchants env for unit tests: public values from .env.example and throwaway random keys.
 *
 * Roadmap: R4.02, R4.12
 */
import { Keypair } from '@stellar/stellar-sdk';

const secret = () => Keypair.random().secret();
export const VALID: Record<string, string> = {
  NETWORK: 'stellar:testnet',
  RPC_URL: 'https://soroban-testnet.stellar.org',
  HORIZON_URL: 'https://horizon-testnet.stellar.org',
  INDEXER_URL: 'https://testnet.mercurydata.app/rest/smart-account-indexer',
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
  RELAY_SPONSOR_SECRET: secret(),
  FAUCET_SECRET: secret(),
  MERCHANT_ARTICLE_SECRET: secret(),
  MERCHANT_AI_SECRET: secret(),
  MERCHANT_FILES_SECRET: secret(),
  MPP_SECRET_KEY: 'm'.repeat(40),
};
