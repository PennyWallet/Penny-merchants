/**
 * One x402 paywall for a paid route: the official `@x402/hono` middleware, priced by our configured USDC
 * contract ID (assets match by contract ID, D9; never the library's default asset), settled by the
 * in-process facilitator (D23).
 *
 * Roadmap: R4.03, R4.05 · Design: ARCHITECTURE.md §8.5
 */
import type { FacilitatorClient } from '@x402/core/server';
import { paymentMiddleware, x402ResourceServer } from '@x402/hono';
import { ExactStellarScheme } from '@x402/stellar/exact/server';
import type { MiddlewareHandler } from 'hono';
import type { ServerEnv } from '../env.js';

export interface PaidRoute {
  /** `@x402/hono` pattern, e.g. `GET /article/:slug`. */
  pattern: string;
  /** Base units of USDC (7 decimals), as a decimal string. */
  amount: string;
  payTo: string;
  description: string;
  mimeType: string;
}

export function paywall(
  env: ServerEnv,
  facilitator: FacilitatorClient,
  route: PaidRoute,
): MiddlewareHandler {
  const { config } = env;
  const server = new x402ResourceServer(facilitator).register(
    config.network,
    new ExactStellarScheme(),
  );
  return paymentMiddleware(
    {
      [route.pattern]: {
        accepts: [
          {
            scheme: 'exact',
            price: { asset: config.usdcSac, amount: route.amount },
            network: config.network,
            payTo: route.payTo,
          },
        ],
        description: route.description,
        mimeType: route.mimeType,
      },
    },
    server,
  );
}
