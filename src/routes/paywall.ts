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
import { ANSWER_SHOP, FILE_SHOP, GREEDY_SITE, PUBLICATION } from '../content/catalogue.js';
import type { ServerEnv } from '../env.js';
import { BASE_CSS } from './theme.js';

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

const PAYWALL_CSS = `
body { min-height: 100vh; min-height: 100svh; display: flex; flex-direction: column; }
.top { display: flex; justify-content: space-between; align-items: baseline; gap: 0.5rem 1.5rem; flex-wrap: wrap;
  padding-top: 1.25rem; padding-bottom: 0.9rem; }
.wordmark { font: 700 clamp(1.5rem, 3.4vw, 2rem)/1 var(--serif); letter-spacing: -0.03em; }
.top > span:last-child { color: var(--ink-2); font-size: 0.95rem; }
main { flex: 1; display: grid; gap: clamp(2.5rem, 6vw, 5rem); align-content: center;
  padding-top: clamp(2.5rem, 7vw, 5rem); padding-bottom: clamp(3rem, 7vw, 5rem); }
@media (min-width: 900px) { main { grid-template-columns: 7fr 5fr; align-items: end; } }
h1 { font: 600 clamp(2.2rem, 5vw, 3.75rem)/1 var(--serif); letter-spacing: -0.03em; }
h1 .code { display: block; font-size: clamp(6.5rem, 22vw, 15rem); line-height: 0.82; letter-spacing: -0.06em;
  color: var(--accent); margin-bottom: 0.15em; }
h1 .code span { display: inline-block; animation: rise 800ms var(--ease-out) both; }
h1 .code span:nth-child(2) { animation-delay: 90ms; }
h1 .code span:nth-child(3) { animation-delay: 180ms; }
.say { margin-top: 1.75rem; max-width: 34rem; font: 400 clamp(1.1rem, 1.6vw, 1.25rem)/1.5 var(--serif); }
.ticket { background: var(--paper-2); padding: clamp(1.4rem, 3vw, 2rem); animation: rise 800ms var(--ease-out) 300ms both; }
.ticket dl { margin: 0; display: grid; grid-template-columns: auto 1fr; gap: 0.7rem 1.5rem; }
.ticket dt { color: var(--ink-2); }
.ticket dd { margin: 0; font-weight: 600; text-align: right; overflow-wrap: anywhere; }
.ticket .amount { font: 700 clamp(2rem, 4vw, 2.6rem)/1 var(--serif); letter-spacing: -0.02em; }
.ticket p { margin-top: 1.6rem; }
.ticket .btn { margin-top: 1rem; }
.note { color: var(--ink-2); font-size: 0.95rem; }
.ticket .note { margin-top: 1.25rem; }
footer { padding-bottom: 2rem; }
.shop-files { --paper: #161e1a; --paper-2: #1f2a25; --ink: #e9f0eb; --ink-2: #b9c8c0; --accent: #5fd3a3;
  --accent-ink: #0b1210; --accent-hover: #8be3bd; color-scheme: dark; }
.shop-files .wordmark { font-family: var(--sans); font-weight: 750; letter-spacing: -0.04em; }
.shop-files .bar { background: var(--accent); }
`;

interface Storefront {
  name: string;
  noun: string;
  className: string;
  /** The page only makes sense paid by the extension, so it offers no web app link (R9.30). */
  extensionOnly?: boolean;
}

/** Which demo shop a paid URL belongs to, from its path; anything else gets the umbrella name. */
function storefront(resource: string): Storefront {
  let path = '';
  try {
    path = new URL(resource).pathname;
  } catch {
    path = '';
  }
  if (path.startsWith('/article/')) {
    return { name: PUBLICATION.name, noun: 'This article', className: 'shop-article' };
  }
  if (path.startsWith('/files/')) {
    return { name: FILE_SHOP.name, noun: 'This file', className: 'shop-files' };
  }
  if (path.startsWith('/ai/')) {
    return { name: ANSWER_SHOP.name, noun: 'This answer', className: 'shop-article' };
  }
  if (path.startsWith('/drain/')) {
    return {
      name: GREEDY_SITE.name,
      noun: 'This page',
      className: 'shop-article',
      extensionOnly: true,
    };
  }
  return { name: 'Penny demo merchants', noun: '', className: 'shop-article' };
}

/** A short form of a Stellar address for display: first and last four characters. */
function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address;
}

export interface PaywallPage {
  resource: string;
  protocol: 'x402' | 'MPP';
  /** Base units, as a decimal string. */
  amount?: string | undefined;
  payTo?: string | undefined;
  description?: string | undefined;
}

export function pennyPaywall(pwaOrigin: string): PaywallProvider {
  return {
    generateHtml: (required: PaymentRequired): string =>
      paywallHtml(pwaOrigin, {
        resource: required.resource.url,
        protocol: 'x402',
        amount: required.accepts[0]?.amount,
        payTo: required.accepts[0]?.payTo,
        description: required.resource.description,
      }),
  };
}

/** The 402 page a browser sees without Penny. Every value is escaped; amounts are base-unit strings. */
export function paywallHtml(pwaOrigin: string, page: PaywallPage): string {
  const { resource } = page;
  const amount =
    page.amount !== undefined && /^[0-9]+$/.test(page.amount) ? formatUsdc(page.amount) : undefined;
  const price = amount === undefined ? 'a payment' : `${amount} test USDC`;
  const pay = escapeHtml(payLink(pwaOrigin, resource));
  const shop = storefront(resource);
  const noun = shop.noun !== '' ? shop.noun : (page.description ?? 'This page');
  let home = '';
  try {
    home = new URL('/', resource).toString();
  } catch {
    home = '';
  }
  const payTo =
    page.payTo !== undefined && page.payTo !== ''
      ? `<dt>Pays to</dt><dd class="num" title="${escapeHtml(page.payTo)}">${escapeHtml(shortAddress(page.payTo))}</dd>`
      : '';
  const how =
    shop.extensionOnly === true
      ? `<p><strong>Leave this page open and don't click anything here.</strong> The Penny extension pays it in up to 30 seconds, or opens a window to ask you. Answer in that window.</p>
<p class="note">Nothing happening? Click the Penny icon in Chrome's toolbar: it says if a limit was reached. Without the extension, this demo doesn't run.</p>`
      : `<p>With the Penny extension installed, this page pays and reloads by itself. Or pay from the web app:</p>
<a class="btn" href="${pay}">Pay with Penny <span class="arrow" aria-hidden="true">→</span></a>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Payment required · ${escapeHtml(shop.name)}</title>
<style>${BASE_CSS}${PAYWALL_CSS}</style>
</head><body class="${shop.className}">
<header><div class="wrap top"><span class="wordmark">${escapeHtml(shop.name)}</span><span>Stellar testnet demo</span></div>
<div class="wrap"><div class="bar in"></div></div></header>
<main class="wrap">
<div>
<h1><span class="code" aria-hidden="true"><span>4</span><span>0</span><span>2</span></span>Payment required</h1>
<p class="say in" style="--d:200ms">${escapeHtml(noun)} costs <strong>${escapeHtml(price)}</strong> on Stellar testnet (HTTP 402, ${page.protocol}).</p>
</div>
<section class="ticket" aria-label="Price">
<dl>
<dt>Price</dt><dd class="amount num">${escapeHtml(amount ?? '—')}</dd>
<dt>Currency</dt><dd>test USDC</dd>
<dt>Network</dt><dd>Stellar testnet</dd>
${payTo}
</dl>
${how}
<p class="note">Testnet only. Test USDC has no value.</p>
</section>
</main>
<footer class="wrap"><p class="note">${home === '' ? '' : `<a class="link" href="${escapeHtml(home)}">All demo shops</a>`}</p></footer>
</body></html>`;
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
 * Lets the PWA (and only the PWA's origin) pay paid routes with fetch: read the 402 and its x402 or MPP
 * headers, resend with `PAYMENT-SIGNATURE` or `Authorization`, and read the settlement receipt (PAY10, `/pay?url=`). GET only.
 */
export function paidCors(env: ServerEnv): MiddlewareHandler {
  return cors({
    origin: env.config.pwaOrigin,
    allowMethods: ['GET'],
    allowHeaders: ['PAYMENT-SIGNATURE', 'Authorization'],
    exposeHeaders: [
      'PAYMENT-REQUIRED',
      'PAYMENT-RESPONSE',
      'WWW-Authenticate',
      'Payment-Receipt',
      'Content-Disposition',
    ],
  });
}
