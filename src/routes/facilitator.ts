/**
 * /facilitator: our x402 facilitator for other people's testnet shops (D34). The stock facilitator refuses
 * wallets with an on-chain spending limit (D23), so a shop that wants to be paid by Penny points the official
 * `HTTPFacilitatorClient` here instead. Same wire format: GET /supported, POST /verify, POST /settle.
 * - It checks and submits payments the buyer already signed. It can't change the amount or the payee, and never
 *   holds money: USDC goes straight from the buyer to the shop.
 * - It pays the network fee, so strangers can spend our test XLM. Limits: only this network and USDC; a global
 *   rate counted in memory and from the fee account's own history (D29); and a reserve kept for our own shops.
 * - No CORS: shops call it from their server.
 *
 * Roadmap: R10.09 · Design: Decision.md D34, ARCHITECTURE.md §8.5
 */
import {
  PaymentPayloadV2Schema,
  PaymentRequirementsV2Schema,
  type PaymentPayloadV2,
} from '@x402/core/schemas';
import type { FacilitatorClient } from '@x402/core/server';
import type { PaymentPayload, PaymentRequirements } from '@x402/core/types';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { ServerEnv } from '../env.js';

export const SETTLE_WINDOW_MS = 60_000;
/** Per minute, all shops together (ours included, when read from the chain). */
export const SETTLES_PER_WINDOW = 20;
/** Checks cost a simulation each, not XLM. */
export const VERIFIES_PER_WINDOW = 120;
/** 1,000 XLM stays for our own shops: about 28,000 payments at 0.035 XLM. */
export const RESERVE_STROOPS = 10_000_000_000n;
const MAX_BODY_CHARS = 64_000;

export interface FacilitatorAccount {
  /** How many transactions the fee account paid for since `since` (ms), whichever instance sent them. */
  sentSince(since: number): Promise<number>;
  /** Native balance in stroops; undefined when the account doesn't exist. */
  xlmBalance(): Promise<bigint | undefined>;
}

export interface FacilitatorRouteDeps {
  client: FacilitatorClient;
  account: FacilitatorAccount;
  now?: () => number;
}

const bodySchema = z.object({ paymentPayload: z.unknown(), paymentRequirements: z.unknown() });

/** The library's schema types and its wire types describe the same v2 objects; the schema has checked them. */
function parseBody(
  text: string,
): { payload: PaymentPayload; requirements: PaymentRequirements } | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  const body = bodySchema.safeParse(json);
  if (!body.success) return undefined;
  const payload = PaymentPayloadV2Schema.safeParse(body.data.paymentPayload);
  const requirements = PaymentRequirementsV2Schema.safeParse(body.data.paymentRequirements);
  if (!payload.success || !requirements.success) return undefined;
  const p: PaymentPayloadV2 = payload.data;
  return { payload: p as PaymentPayload, requirements: requirements.data as PaymentRequirements };
}

export function facilitatorRoutes(env: ServerEnv, deps: FacilitatorRouteDeps): Hono {
  const now = deps.now ?? Date.now;
  const app = new Hono();
  let settles: number[] = [];
  let verifies: number[] = [];

  /**
   * A refusal before anything is submitted, in x402's own answer shape: the shop then tells the buyer the payment
   * failed. A bare error would make it answer 500, and the buyer couldn't know whether they paid.
   */
  const refuse = (c: Context, step: 'verify' | 'settle', status: 429 | 503, reason: string) => {
    c.header('Retry-After', String(SETTLE_WINDOW_MS / 1000));
    return c.json(
      step === 'verify'
        ? { isValid: false, invalidReason: reason }
        : { success: false, errorReason: reason, transaction: '', network: env.config.network },
      status,
    );
  };
  const read = async (c: Context) => {
    const text = await c.req.text();
    const parsed = text.length > MAX_BODY_CHARS ? undefined : parseBody(text);
    // Both sides must name our network and USDC contract: the library then checks they match each other.
    return parsed !== undefined &&
      [parsed.requirements, parsed.payload.accepted].every(
        (r) => r.network === env.config.network && r.asset === env.config.usdcSac,
      )
      ? parsed
      : undefined;
  };
  const badRequest = (c: Context) =>
    c.json(
      {
        error: 'invalid_request',
        message: `Send an x402 v2 {paymentPayload, paymentRequirements} for USDC on ${env.config.network}.`,
      },
      400,
    );

  app.get('/facilitator/supported', async (c) => c.json(await deps.client.getSupported()));

  app.post('/facilitator/verify', async (c) => {
    const parsed = await read(c);
    if (parsed === undefined) return badRequest(c);
    const t = now();
    verifies = verifies.filter((at) => t - at < SETTLE_WINDOW_MS);
    if (verifies.length >= VERIFIES_PER_WINDOW) return refuse(c, 'verify', 429, 'rate_limited');
    verifies.push(t);
    try {
      return c.json(await deps.client.verify(parsed.payload, parsed.requirements));
    } catch {
      return refuse(c, 'verify', 503, 'network_unavailable');
    }
  });

  app.post('/facilitator/settle', async (c) => {
    const parsed = await read(c);
    if (parsed === undefined) return badRequest(c);
    const [onChain, xlm] = await Promise.all([
      deps.account.sentSince(now() - SETTLE_WINDOW_MS).catch(() => {
        console.warn('[facilitator] on-chain history unreadable; limiting from memory only');
        return 0;
      }),
      deps.account.xlmBalance().catch(() => undefined),
    ]);
    // An unreadable balance refuses too: the network is down, and this limit protects the shops we run.
    if (xlm === undefined) return refuse(c, 'settle', 503, 'network_unavailable');
    if (xlm < RESERVE_STROOPS) return refuse(c, 'settle', 503, 'facilitator_low_on_fees');
    const t = now();
    settles = settles.filter((at) => t - at < SETTLE_WINDOW_MS);
    if (Math.max(settles.length, onChain) >= SETTLES_PER_WINDOW)
      return refuse(c, 'settle', 429, 'rate_limited');
    settles.push(t);
    try {
      return c.json(await deps.client.settle(parsed.payload, parsed.requirements));
    } catch {
      // Unlike a refusal: it may have been submitted before the failure, so don't claim it wasn't.
      return c.json({ error: 'unavailable', message: 'The testnet did not answer.' }, 502);
    }
  });
  return app;
}
