/**
 * GET /drain : a free page that explains the demo and starts it. GET /drain/:n : x402, 0.09 USDC, and once
 * paid it opens the next page a second later, like a greedy site would. Penny asks when automatic payments
 * come too close together (rate limit) and refuses at the site budget (1 USDC a day), so page 12 can't be
 * paid from a fresh budget: 11 × 0.09 = 0.99.
 * - The loop is a `<meta refresh>`: the paid pages stay script-free (theme.ts), and the web app's sandboxed
 *   preview doesn't follow it.
 * - It ends at DRAIN_LAST for any wallet, so a client without limits can't be charged forever. Page numbers
 *   past it get a 404 BEFORE any payment is asked for.
 *
 * Roadmap: R4.11 · Req: M4, L6, L7 · Design: ARCHITECTURE.md §8.5
 */
import type { FacilitatorClient } from '@x402/core/server';
import { Keypair } from '@stellar/stellar-sdk';
import { Hono } from 'hono';
import { html, raw } from 'hono/html';
import { GREEDY_SITE } from '../content/catalogue.js';
import type { ServerEnv } from '../env.js';
import { formatUsdc, paywall } from './paywall.js';
import { BASE_CSS } from './theme.js';

/** 0.09 USDC in base units (7 decimals): just under Penny's 0.10 auto-pay limit. */
export const DRAIN_PRICE = '900000';
/** The loop stops here whatever the wallet allows. Penny's site budget refuses page 12 at the latest. */
export const DRAIN_LAST = 15;
const PAGE = /^[1-9][0-9]?$/;

/** The page number, or undefined when it isn't one this demo serves. */
export function drainPage(raw: string): number | undefined {
  if (!PAGE.test(raw)) return undefined;
  const n = Number.parseInt(raw, 10);
  return n <= DRAIN_LAST ? n : undefined;
}

const DRAIN_CSS = `
.top { display: flex; justify-content: space-between; align-items: baseline; gap: 0.5rem 1.5rem; flex-wrap: wrap;
  padding-top: 1.25rem; padding-bottom: 0.9rem; }
.wordmark { font: 700 clamp(1.5rem, 3.4vw, 2rem)/1 var(--serif); letter-spacing: -0.03em; }
.top > span:last-child { color: var(--ink-2); font-size: 0.95rem; }
.sheet { max-width: 44rem; padding-top: clamp(2.5rem, 7vw, 5rem); padding-bottom: clamp(3rem, 8vw, 6rem); }
h1 { font: 600 clamp(2.2rem, 6vw, 3.9rem)/1.02 var(--serif); letter-spacing: -0.03em; }
.sheet p, .sheet ol { margin-top: 1.4rem; max-width: 36rem; font-size: 1.1rem; }
.sheet ol { padding-left: 1.4rem; }
.sheet li + li { margin-top: 0.6rem; }
.warn { background: var(--paper-2); padding: 1.1rem 1.3rem; }
.sheet .note { color: var(--ink-2); font-size: 0.95rem; }
`;

function page(title: string, body: ReturnType<typeof html>, next?: string) {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        ${next === undefined ? '' : html`<meta http-equiv="refresh" content="1; url=${next}" />`}
        <title>${title} · ${GREEDY_SITE.name}</title>
        <style>
          ${raw(BASE_CSS + DRAIN_CSS)}
        </style>
      </head>
      <body>
        <header>
          <div class="wrap top">
            <span class="wordmark">${GREEDY_SITE.name}</span>
            <span>Greedy-site demo · Stellar testnet</span>
          </div>
          <div class="wrap"><div class="bar"></div></div>
        </header>
        <main class="wrap sheet">${body}</main>
      </body>
    </html>`;
}

export function renderDrainStart() {
  const price = formatUsdc(DRAIN_PRICE);
  return page(
    'Can a site drain your wallet?',
    html`<h1>Can a site drain your wallet?</h1>
      <p>
        This one tries. Every page costs ${price} test USDC, small enough for Penny to pay by
        itself, and each paid page opens the next one a second later.
      </p>
      <ol>
        <li>Penny asks before the first payment. Tick the box to trust this site, then pay.</li>
        <li>
          When automatic payments come less than 10 seconds apart, Penny stops and asks you again.
        </li>
        <li>
          At 1 USDC in a day for one site, Penny refuses. Open the Penny icon to see “Limit
          reached”.
        </li>
      </ol>
      <p class="warn">
        This uses up to 1 test USDC, and all these demo shops count as one site. Once the limit is
        reached, Penny won't pay the articles or files here either until 24 hours have passed.
      </p>
      <p><a class="btn" href="/drain/1">Start the demo</a></p>
      <p class="note">
        Needs the Penny extension, and only its windows need a click. Close the tab or press Cancel
        in Penny to stop. To run it again in the same tab, wait a minute.
        <a class="link" href="/">All demo shops</a>
      </p>`,
  );
}

export function renderDrainPage(n: number) {
  const price = formatUsdc(DRAIN_PRICE);
  if (n >= DRAIN_LAST) {
    return page(
      `Page ${n} paid`,
      html`<h1>Page ${n} paid. The demo stops here.</h1>
        <p>
          Your wallet paid every page without refusing. Penny would have stopped at 1 USDC for this
          site.
        </p>
        <p><a class="link" href="/drain">Back to the start</a></p>`,
    );
  }
  return page(
    `Page ${n} paid`,
    html`<h1>Page ${n} paid. Now the next one.</h1>
      <p>This page took ${price} test USDC. It opens page ${n + 1} in a second and asks again.</p>
      <p><a class="link" href="/drain">Stop and go back to the start</a></p>`,
    `/drain/${n + 1}`,
  );
}

export function drainRoutes(env: ServerEnv, facilitator: FacilitatorClient): Hono {
  const payTo = Keypair.fromSecret(env.merchantSecrets.article).publicKey();
  const app = new Hono();
  app.get('/drain', (c) => c.html(renderDrainStart()));
  // Checked before the paywall: nobody is asked to pay for a page that does not exist.
  app.use('/drain/:n', async (c, next) => {
    if (drainPage(c.req.param('n')) === undefined) return c.notFound();
    await next();
  });
  app.use(
    paywall(env, facilitator, {
      pattern: 'GET /drain/:n',
      amount: DRAIN_PRICE,
      payTo,
      description: 'Greedy-site demo page',
      mimeType: 'text/html',
    }),
  );
  app.get('/drain/:n', (c) => {
    const n = drainPage(c.req.param('n'));
    return n === undefined ? c.notFound() : c.html(renderDrainPage(n));
  });
  return app;
}
