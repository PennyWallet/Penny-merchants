/** @jsxRuntime automatic @jsxImportSource hono/jsx */
/**
 * GET / : the demo index: what each route costs, direct links, and "Pay with Penny" payment links
 * (`<PWA>/pay?url=<resource>`, PAY10). Links are built from the request's own origin, so the page also
 * works when opened from a phone through a LAN address. Rendered with Hono JSX, which escapes every value.
 * The pragma above keeps Hono's JSX whatever tsconfig the loader picks (tsx started elsewhere used React's).
 * Each pay link also has a QR code for a phone (qr.ts, T28).
 *
 * Roadmap: R4.09 · Req: PAY10 · Design: ARCHITECTURE.md §8.5
 */
import { Hono } from 'hono';
import { raw } from 'hono/html';
import { ANSWER_SHOP, BLURBS, FILE_SHOP, PUBLICATION } from '../content/catalogue.js';
import type { ServerEnv } from '../env.js';
import { ANSWER_PRICE } from './ai.js';
import { ARTICLE_PRICE, loadArticles } from './article.js';
import { FILE_PRICE, loadFiles } from './files.js';
import { formatUsdc, payLink } from './paywall.js';
import { qrSvg } from './qr.js';
import { BASE_CSS } from './theme.js';

export interface DemoLink {
  title: string;
  path: string;
  /** Base units of USDC (7 decimals). */
  amount: string;
  note: string;
  /** One line about what is behind the link (index page only). */
  blurb?: string | undefined;
  /** File size in bytes, for downloads. */
  bytes?: number | undefined;
}

/** The web app's icon (`apps/web/public/penny-mark.svg`). */
const PENNY_MARK =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="15" fill="#5fd3a3"/><circle cx="16" cy="16" r="12.25" fill="none" stroke="#0b1210" stroke-opacity=".4" stroke-width=".75"/><path d="M13 23V9.5h3.75a4 4 0 0 1 0 8H13" fill="none" stroke="#0b1210" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** `mpp`: whether `/ai/answer` is on (it needs MPP_SECRET_KEY). */
export function demoLinks(mpp = true): DemoLink[] {
  const links: DemoLink[] = [];
  for (const a of loadArticles().values()) {
    links.push({
      title: a.title,
      path: `/article/${a.slug}`,
      amount: ARTICLE_PRICE,
      note: 'auto-pays once you trust the site',
      blurb: BLURBS[a.slug],
    });
  }
  for (const f of loadFiles().values()) {
    links.push({
      title: f.id,
      path: `/files/${f.id}`,
      amount: FILE_PRICE,
      note: 'above the auto-pay limit: always asks',
      blurb: BLURBS[f.id],
      bytes: f.bytes.length,
    });
  }
  if (mpp) {
    links.push({
      title: 'What is HTTP 402?',
      path: '/ai/answer',
      amount: ANSWER_PRICE,
      note: 'auto-pays once you trust the site',
      blurb: BLURBS['answer'],
    });
  }
  return links;
}

const INDEX_CSS = `
.phone { padding-top: clamp(3rem, 8vw, 5.5rem); }
.phone-head { display: grid; gap: 0.6rem; max-width: 38rem; margin-bottom: 1.75rem; }
.phone-head h2 { font: 600 clamp(1.6rem, 3.4vw, 2.2rem)/1.1 var(--serif); letter-spacing: -0.02em; }
.phone-head p { color: var(--ink-2); }
.codes { list-style: none; margin: 0; padding: 0; display: grid; gap: 1.25rem;
  grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr)); max-width: 56rem; }
.code { background: var(--paper-2); padding: 1rem; display: grid; gap: 0.35rem; }
.qr { display: block; background: #e9f0eb; padding: 0.4rem; border-radius: 2px; }
.qr svg { display: block; width: 100%; height: auto; }
.code-title { font-weight: 600; font-size: 0.95rem; overflow-wrap: anywhere; margin-top: 0.5rem; }
.code .price { color: var(--accent); font-size: 0.9rem; }
.top { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; flex-wrap: wrap;
  padding-top: 1.1rem; padding-bottom: 1.1rem; font-size: 0.95rem; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.top strong { font-weight: 650; }
.top span { color: var(--ink-2); }

.hero { display: grid; gap: clamp(2.5rem, 5vw, 4.5rem); padding-top: clamp(2.5rem, 7vw, 6.5rem);
  padding-bottom: clamp(4.5rem, 10vw, 9rem); align-items: end; }
@media (min-width: 960px) { .hero { grid-template-columns: 7fr 5fr; } }
.hero h1 { font: 600 clamp(2.2rem, 5.6vw, 5.4rem)/0.98 var(--serif); letter-spacing: -0.03em; }
.hero .lede { margin-top: 2rem; max-width: 34rem; font-size: clamp(1.1rem, 1.5vw, 1.3rem); line-height: 1.5; }
.hero .how { margin-top: 1rem; max-width: 34rem; color: var(--ink-2); }
.actions { margin-top: 2.25rem; display: flex; flex-wrap: wrap; align-items: center; gap: 0.9rem 1.5rem; }

.wire { margin: 0; background: var(--ledger); color: var(--ledger-ink); padding: clamp(1.25rem, 3vw, 2rem); }
.wire pre { margin: 0; white-space: pre-wrap; word-break: break-word; line-height: 1.75; font-size: clamp(0.8rem, 1.05vw, 0.92rem); }
.wire .ln { display: block; }
.wire .req { color: var(--ledger-ink); }
.wire .st { color: var(--ledger-accent); font-weight: 600; }
.wire .hd { color: var(--ledger-ink-2); padding-left: 1.5ch; }
.wire .step { color: var(--ledger-ink); font-family: var(--sans); font-style: italic; margin: 0.6rem 0; }
.wire figcaption { margin-top: 1.25rem; color: var(--ledger-ink-2); font-size: 0.9rem; }
.wire .ln { animation: fade 500ms ease both; animation-delay: var(--d, 0ms); }

.mast-name { font: 700 clamp(3.2rem, 11vw, 9.5rem)/0.9 var(--serif); letter-spacing: -0.045em; }
.mast .bar { margin-top: 1.1rem; }
.dateline { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.4rem 2rem;
  padding: 0.85rem 0 0; font: 500 1rem/1.4 var(--serif); }
.dateline span:last-child { color: var(--ink-2); }
.dateline .cap::first-letter { text-transform: uppercase; }

.stories { list-style: none; margin: clamp(2.5rem, 5vw, 4rem) 0 0; padding: 0; display: grid; gap: 3rem clamp(2rem, 5vw, 5rem); }
@media (min-width: 820px) { .stories { grid-template-columns: 1fr 1fr; } }
.story { display: flex; flex-direction: column; gap: 1rem; }
.story h3 { font: 600 clamp(1.9rem, 3.4vw, 2.9rem)/1.04 var(--serif); letter-spacing: -0.02em; }
.story h3 a { text-decoration-line: underline; text-decoration-thickness: 0.06em;
  text-decoration-color: transparent; transition: text-decoration-color 240ms ease; }
.story h3 a:hover { text-decoration-color: currentColor; }
.story .blurb { font: 400 1.15rem/1.5 var(--serif); max-width: 30rem; }
.buy { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem 1.25rem; margin-top: 0.5rem; }
.price { font-weight: 650; }
.note { color: var(--ink-2); font-size: 0.95rem; }

.ledger { background: var(--ledger); color: var(--ledger-ink); margin-top: clamp(6rem, 12vw, 11rem);
  padding: clamp(4rem, 9vw, 8rem) 0; }
.ledger a:focus-visible, .ledger .btn:focus-visible { outline-color: var(--ledger-accent); }
.ledger .btn { background: var(--ledger-accent); color: var(--ledger); }
.ledger .btn:hover { background: #8be3bd; }
.shop-head { display: grid; gap: 1.5rem 3rem; align-items: end; }
@media (min-width: 900px) { .shop-head { grid-template-columns: auto 1fr; } }
.shop-name { font: 750 clamp(2.8rem, 8.5vw, 7.5rem)/0.92 var(--sans); letter-spacing: -0.045em; }
.shop-head p { max-width: 30rem; font-size: 1.15rem; color: var(--ledger-ink); }
.shop-head p + p { color: var(--ledger-ink-2); font-size: 1rem; margin-top: 0.5rem; }

.files { width: 100%; border-collapse: collapse; margin-top: clamp(3rem, 6vw, 4.5rem); }
.files th { text-align: left; font: 500 0.92rem/1.3 var(--sans); color: var(--ledger-ink-2);
  padding: 0 1rem 0.9rem 0; }
.files td { padding: 1.4rem 1rem 1.4rem 0; vertical-align: top; border-top: 2px solid var(--ledger-2); }
.files td:last-child, .files th:last-child { padding-right: 0; text-align: right; }
.files .fname { font-weight: 650; font-size: 1.1rem; }
.files .fname a { text-decoration: none; }
.files .fname a:hover { text-decoration: underline; }
.files .what { color: var(--ledger-ink-2); max-width: 26rem; }
.files .price { color: var(--ledger-accent); white-space: nowrap; }
.files .size { white-space: nowrap; color: var(--ledger-ink-2); }
.files tbody tr { transition: background-color 200ms ease; }
.files tbody tr:hover { background: var(--ledger-2); }
@media (max-width: 759px) {
  .files thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  .files, .files tbody, .files tr, .files td { display: block; }
  .files tr { padding: 1.5rem 0; border-top: 2px solid var(--ledger-2); }
  .files td { border: 0; padding: 0.2rem 0; text-align: left !important; }
  .files td:last-child { margin-top: 0.9rem; }
  .files tbody tr:hover { background: none; }
}

.desk { display: grid; gap: 2.5rem clamp(2rem, 6vw, 6rem); padding-top: clamp(5rem, 10vw, 9rem); }
@media (min-width: 820px) { .desk { grid-template-columns: 1fr 1fr; } }
.desk h2 { font: 600 clamp(1.7rem, 3vw, 2.4rem)/1.1 var(--serif); letter-spacing: -0.02em; margin-bottom: 1rem; }
.desk p { max-width: 32rem; }
.desk code { background: var(--paper-2); padding: 0.1em 0.35em; }

.foot { margin-top: clamp(5rem, 9vw, 8rem); background: var(--paper-2); padding: clamp(3rem, 6vw, 5rem) 0 2.5rem; }
.foot .big { font: 700 clamp(2.6rem, 10.5vw, 10rem)/0.9 var(--serif); letter-spacing: -0.05em; }
.foot p { margin-top: 1.75rem; font-size: 1rem; }

@media (prefers-reduced-motion: no-preference) {
  @supports (animation-timeline: view()) {
    .reveal { animation: rise linear both; animation-timeline: view(); animation-range: entry 0% entry 55%; }
  }
}
`;

/** The x402 exchange behind every paid link, shown line by line on the index page. */
function Wire(props: { path: string; price: string }) {
  const lines: [string, string][] = [
    ['req', `GET ${props.path}`],
    ['st', '402 Payment Required'],
    ['hd', `PAYMENT-REQUIRED: ${props.price} USDC`],
    ['step', 'Penny checks your limits and signs once.'],
    ['req', `GET ${props.path}`],
    ['hd', 'PAYMENT-SIGNATURE: one signed transfer'],
    ['st', '200 OK'],
    ['hd', 'PAYMENT-RESPONSE: settled on-chain'],
  ];
  return (
    <figure class="wire in" style="--d:250ms">
      <pre>
        <code>
          {lines.map(([kind, text], i) => (
            <span class={`ln ${kind}`} style={`--d:${600 + i * 260}ms`}>
              {text}
            </span>
          ))}
        </code>
      </pre>
      <figcaption>What happens when Penny opens a paid page.</figcaption>
    </figure>
  );
}

export function indexRoutes(
  env: ServerEnv,
  links: DemoLink[] = demoLinks(env.mppSecretKey !== undefined),
): Hono {
  const app = new Hono();
  // Browsers ask for this on every page, the paid ones included, so it needs no <link> anywhere.
  app.get('/favicon.ico', (c) =>
    c.body(PENNY_MARK, 200, {
      'Content-Type': 'image/svg+xml',
      'Cache-Control': 'public, max-age=86400',
    }),
  );
  app.get('/', async (c) => {
    const origin = new URL(c.req.url).origin;
    const articles = links.filter((l) => l.path.startsWith('/article/'));
    const files = links.filter((l) => l.path.startsWith('/files/'));
    const answers = links.filter((l) => l.path.startsWith('/ai/'));
    const first = articles[0];
    const codes = await Promise.all(
      links.map(async (l) => {
        const href = payLink(env.config.pwaOrigin, `${origin}${l.path}`);
        return { link: l, href, svg: await qrSvg(href) };
      }),
    );
    return c.html(
      '<!doctype html>' +
        (
          <html lang="en">
            <head>
              <meta charset="utf-8" />
              <meta name="viewport" content="width=device-width, initial-scale=1" />
              <meta name="theme-color" content="#0e1311" />
              <title>Penny demo merchants</title>
              <style>{raw(BASE_CSS + INDEX_CSS)}</style>
            </head>
            <body>
              <header class="wrap top">
                <strong>Penny demo merchants</strong>
                <span>Stellar testnet · test USDC only</span>
              </header>

              <main>
                <section class="wrap hero" aria-labelledby="title">
                  <div>
                    <h1 id="title" class="in">
                      Shops that charge per request.
                    </h1>
                    <p class="lede in" style="--d:120ms">
                      Make-believe websites on <strong>Stellar testnet</strong>. Every page answers
                      with HTTP 402 and a price in test USDC (x402 or MPP), and Penny pays it within
                      the limits your account enforces on-chain.
                    </p>
                    <p class="how in" style="--d:200ms">
                      Open a link with the Penny extension installed, or use “Pay with Penny” to pay
                      from the web app.
                    </p>
                    {first !== undefined && (
                      <div class="actions in" style="--d:280ms">
                        <a
                          class="btn"
                          href={payLink(env.config.pwaOrigin, `${origin}${first.path}`)}
                        >
                          Pay {formatUsdc(first.amount)} for an article{' '}
                          <span class="arrow" aria-hidden="true">
                            →
                          </span>
                        </a>
                        <a class="link" href="#small-change">
                          See everything for sale
                        </a>
                      </div>
                    )}
                  </div>
                  <Wire
                    path={first?.path ?? '/article'}
                    price={formatUsdc(first?.amount ?? ARTICLE_PRICE)}
                  />
                </section>

                <section id="small-change" class="wrap" aria-labelledby="sc">
                  <header class="mast">
                    <h2 id="sc" class="mast-name reveal">
                      {PUBLICATION.name}
                    </h2>
                    <div class="bar in" style="--d:300ms" />
                    <p class="dateline">
                      <span>{PUBLICATION.tagline}</span>
                      {first !== undefined && <span class="cap">{first.note}</span>}
                    </p>
                  </header>
                  <ul class="stories">
                    {articles.map((l) => (
                      <li class="story reveal">
                        <h3>
                          <a href={`${origin}${l.path}`}>{l.title}</a>
                        </h3>
                        {l.blurb !== undefined && <p class="blurb">{l.blurb}</p>}
                        <div class="buy">
                          <span class="price num">{formatUsdc(l.amount)} USDC</span>
                          <a class="btn" href={payLink(env.config.pwaOrigin, `${origin}${l.path}`)}>
                            Pay with Penny{' '}
                            <span class="arrow" aria-hidden="true">
                              →
                            </span>
                          </a>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>

                <section id="countinghouse" class="ledger" aria-labelledby="ch">
                  <div class="wrap">
                    <div class="shop-head">
                      <h2 id="ch" class="shop-name reveal">
                        {FILE_SHOP.name}
                      </h2>
                      <div class="reveal">
                        <p>{FILE_SHOP.tagline}</p>
                        <p>
                          Every file is priced above Penny's auto-pay limit, so Penny asks you
                          first, every time.
                        </p>
                      </div>
                    </div>
                    <table class="files">
                      <thead>
                        <tr>
                          <th scope="col">File</th>
                          <th scope="col">What's inside</th>
                          <th scope="col">Size</th>
                          <th scope="col">Price</th>
                          <th scope="col">
                            <span class="sr">Buy</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {files.map((l) => (
                          <tr class="reveal">
                            <td class="fname">
                              <a href={`${origin}${l.path}`}>{l.title}</a>
                            </td>
                            <td class="what">{l.blurb ?? ''}</td>
                            <td class="num size">
                              {l.bytes === undefined ? '' : `${l.bytes} bytes`}
                            </td>
                            <td class="price num">{formatUsdc(l.amount)} USDC</td>
                            <td>
                              <a
                                class="btn"
                                href={payLink(env.config.pwaOrigin, `${origin}${l.path}`)}
                              >
                                Pay with Penny{' '}
                                <span class="arrow" aria-hidden="true">
                                  →
                                </span>
                              </a>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>

                {answers.map((l) => (
                  <section id="short-answer" class="wrap phone" aria-labelledby="sa">
                    <div class="phone-head reveal">
                      <h2 id="sa">{ANSWER_SHOP.name}</h2>
                      <p>{ANSWER_SHOP.tagline} This one is paid with MPP instead of x402.</p>
                    </div>
                    <div class="story reveal">
                      <h3>
                        <a href={`${origin}${l.path}`}>{l.title}</a>
                      </h3>
                      {l.blurb !== undefined && <p class="blurb">{l.blurb}</p>}
                      <div class="buy">
                        <span class="price num">{formatUsdc(l.amount)} USDC</span>
                        <a class="btn" href={payLink(env.config.pwaOrigin, `${origin}${l.path}`)}>
                          Pay with Penny{' '}
                          <span class="arrow" aria-hidden="true">
                            →
                          </span>
                        </a>
                      </div>
                    </div>
                  </section>
                ))}

                <section id="phone" class="wrap phone" aria-labelledby="ph">
                  <div class="phone-head reveal">
                    <h2 id="ph">Pay from your phone</h2>
                    <p>
                      Scan a code with your phone's camera. It opens the payment in the Penny web
                      app, where your passkey approves it.
                    </p>
                  </div>
                  <ul class="codes">
                    {codes.map(({ link, href, svg }) => (
                      <li class="code reveal">
                        <a href={href} class="qr" aria-label={`Pay for ${link.title} with Penny`}>
                          {raw(svg)}
                        </a>
                        <p class="code-title">{link.title}</p>
                        <p class="price num">{formatUsdc(link.amount)} USDC</p>
                      </li>
                    ))}
                  </ul>
                </section>

                <section class="wrap desk" aria-label="Limits demo, test funds and service status">
                  <div class="reveal">
                    <h2>Can a site drain your wallet?</h2>
                    <p>
                      One of these sites tries to charge you again every second.{' '}
                      <a class="link" href={`${origin}/drain`}>
                        Watch Penny stop it
                      </a>
                      .
                    </p>
                  </div>
                  <div class="reveal">
                    <h2>Need test USDC?</h2>
                    <p>
                      The web app's “Get test funds” button calls <code>POST /faucet</code> (2 USDC,
                      once per 10 minutes). Test USDC has no value and works only on Stellar
                      testnet.
                    </p>
                  </div>
                  <div class="reveal">
                    <h2>Is everything up?</h2>
                    <p>
                      Shared testnet services go down now and then. Service status:{' '}
                      <a class="link" href={`${origin}/health`}>
                        /health
                      </a>
                      .
                    </p>
                  </div>
                </section>
              </main>

              <footer class="foot">
                <div class="wrap">
                  <p class="big" aria-hidden="true">
                    Penny demo merchants
                  </p>
                  <p>Testnet only. Test USDC has no value. Prices are demo prices.</p>
                </div>
              </footer>
            </body>
          </html>
        ).toString(),
    );
  });
  return app;
}
