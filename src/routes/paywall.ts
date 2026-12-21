/**
 * One x402 paywall for a paid route: the official `@x402/hono` middleware, priced by our configured USDC
 * contract ID (assets match by contract ID, D9; never the library's default asset), settled by the
 * in-process facilitator (D23). A browser without Penny gets our own 402 page (price + a Pay with Penny
 * link), not the library's default, which tells visitors to install a developer package.
 *
 * Roadmap: R4.03, R4.05 · Design: ARCHITECTURE.md §8.5
 */
import type { FacilitatorClient, PaywallProvider } from '@x402/core/server';
import type { PaymentRequired } from '@x402/core/types';
import { paymentMiddleware, x402ResourceServer } from '@x402/hono';
import { ExactStellarScheme } from '@x402/stellar/exact/server';
import type { MiddlewareHandler } from 'hono';
import { cors } from 'hono/cors';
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

/** Formats base units for display only (7 decimals, no floats). */
export function formatUsdc(amount: string): string {
  const units = BigInt(amount);
  const whole = units / 10_000_000n;
  const frac = (units % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '');
  return `${whole}.${frac.length < 2 ? frac.padEnd(2, '0') : frac}`;
}

/** A payment link: the PWA's /pay with the 402 resource URL (PAY10). */
export function payLink(pwaOrigin: string, resource: string): string {
  const url = new URL('/pay', pwaOrigin);
  url.searchParams.set('url', resource);
  return url.toString();
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

/** The 402 page a browser sees without Penny. Every value is escaped; amounts are base-unit strings. */
export function pennyPaywall(pwaOrigin: string): PaywallProvider {
  return {
    generateHtml(required: PaymentRequired): string {
      const resource = required.resource.url;
      const accepted = required.accepts[0];
      const price =
        accepted !== undefined && /^[0-9]+$/.test(accepted.amount)
          ? `${formatUsdc(accepted.amount)} test USDC`
          : 'a payment';
      const pay = escapeHtml(payLink(pwaOrigin, resource));
      return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Payment required · Penny demo</title>
<style>body{font:17px/1.5 system-ui,sans-serif;max-width:36rem;margin:3rem auto;padding:0 1rem;color:#1a1a1a}a.pay{display:inline-block;margin-top:.5rem;padding:.6rem 1rem;background:#1a1a1a;color:#fff;border-radius:.5rem;text-decoration:none}.note{color:#666;font-size:.9rem}</style>
</head><body>
<h1>Payment required</h1>
<p>${escapeHtml(required.resource.description ?? 'This page')} costs <strong>${escapeHtml(price)}</strong> on Stellar testnet (HTTP 402, x402).</p>
<p>With the Penny extension installed, this page pays and reloads by itself. Or pay from the web app:</p>
<p><a class="pay" href="${pay}">Pay with Penny</a></p>
<p class="note">Testnet only. Test USDC has no value.</p>
</body></html>`;
    },
  };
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
    undefined,
    pennyPaywall(config.pwaOrigin),
  );
}

/**
 * Lets the PWA (and only the PWA's origin) pay paid routes with fetch: read the 402 and its x402 headers,
 * resend with `PAYMENT-SIGNATURE`, and read the settlement receipt (PAY10, `/pay?url=`). GET only.
 */
export function paidCors(env: ServerEnv): MiddlewareHandler {
  return cors({
    origin: env.config.pwaOrigin,
    allowMethods: ['GET'],
    allowHeaders: ['PAYMENT-SIGNATURE'],
    exposeHeaders: ['PAYMENT-REQUIRED', 'PAYMENT-RESPONSE', 'Content-Disposition'],
  });
}
