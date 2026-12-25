/**
 * zod-validated env for the merchants server. Public keys come from @penny/core's schema; the secrets are
 * parsed HERE only and never reach a browser bundle (Constraints.md §1.1, §3.1). Errors name the bad keys
 * and never echo a value.
 *
 * Roadmap: R4.02, R4.07 · Design: ARCHITECTURE.md §12, Decision.md D23
 */
import { parseConfig, type PennyConfig } from '@penny/core';
import { StrKey } from '@stellar/stellar-sdk';
import { z } from 'zod';

const secretSeed = z
  .string()
  .refine((s) => StrKey.isValidEd25519SecretSeed(s), 'must be a Stellar secret seed (S…)');

const serverSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65_535).default(8787),
  /** Pays the facilitator's transaction fees (D23). Funded with friendbot XLM by setup. */
  FACILITATOR_SECRET: secretSeed,
  /** Fee ceiling for a settlement; the first smart-account payment measured 3.79M stroops (spike V1). */
  FACILITATOR_MAX_FEE_STROOPS: z.coerce.number().int().positive().default(5_000_000),
  /** OZ Channels key: unused in the MVP (D24 replaced the OZ proxy with our own sponsor); kept optional. */
  RELAYER_API_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).optional()),
  /** Pays fees for /relay (D24). Setup writes and funds it; empty means /relay is off and /health says so. */
  RELAY_SPONSOR_SECRET: z.preprocess((v) => (v === '' ? undefined : v), secretSeed.optional()),
  FAUCET_SECRET: secretSeed,
  MERCHANT_ARTICLE_SECRET: secretSeed,
  MERCHANT_AI_SECRET: secretSeed,
  MERCHANT_FILES_SECRET: secretSeed,
  /** Signs MPP price offers (D38). Setup writes it; empty means `/ai/answer` is off. Not a Stellar key. */
  MPP_SECRET_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(32).optional()),
});

export interface ServerEnv {
  config: PennyConfig;
  port: number;
  facilitatorSecret: string;
  facilitatorMaxFeeStroops: number;
  relayerApiKey?: string;
  relaySponsorSecret?: string;
  faucetSecret: string;
  merchantSecrets: { article: string; ai: string; files: string };
  mppSecretKey?: string;
}

export class EnvError extends Error {
  constructor(readonly keys: string[]) {
    super(`Invalid merchants .env: ${keys.join(', ')}. Run \`pnpm run setup\` to regenerate it.`);
    this.name = 'EnvError';
  }
}

/** Parses the whole env; collects every bad key from both schemas into one error. */
export function parseServerEnv(env: Record<string, string | undefined>): ServerEnv {
  const bad: string[] = [];
  let config: PennyConfig | undefined;
  try {
    config = parseConfig(env);
  } catch (e) {
    // parseConfig's message lists "KEY: reason" pairs without values; keep just the keys.
    const message = e instanceof Error ? e.message : '';
    for (const m of message.matchAll(/([A-Z][A-Z0-9_]+):/g)) if (m[1]) bad.push(m[1]);
    if (bad.length === 0) bad.push('public config');
  }
  const server = serverSchema.safeParse(env);
  if (!server.success) for (const issue of server.error.issues) bad.push(issue.path.join('.'));
  if (bad.length > 0 || config === undefined || !server.success) {
    throw new EnvError([...new Set(bad)].sort());
  }
  const s = server.data;
  const out: ServerEnv = {
    config,
    port: s.PORT,
    facilitatorSecret: s.FACILITATOR_SECRET,
    facilitatorMaxFeeStroops: s.FACILITATOR_MAX_FEE_STROOPS,
    faucetSecret: s.FAUCET_SECRET,
    merchantSecrets: {
      article: s.MERCHANT_ARTICLE_SECRET,
      ai: s.MERCHANT_AI_SECRET,
      files: s.MERCHANT_FILES_SECRET,
    },
  };
  if (s.RELAYER_API_KEY !== undefined) out.relayerApiKey = s.RELAYER_API_KEY;
  if (s.RELAY_SPONSOR_SECRET !== undefined) out.relaySponsorSecret = s.RELAY_SPONSOR_SECRET;
  if (s.MPP_SECRET_KEY !== undefined) out.mppSecretKey = s.MPP_SECRET_KEY;
  return out;
}
