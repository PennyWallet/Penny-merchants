/** @jsxRuntime automatic @jsxImportSource hono/jsx */
/**
 * GET / : the demo index: what each route costs, direct links, and "Pay with Penny" payment links
 * (`<PWA>/pay?url=<resource>`, PAY10). Links are built from the request's own origin, so the page also
 * works when opened from a phone through a LAN address. Rendered with Hono JSX, which escapes every value.
 * The pragma above keeps Hono's JSX whatever tsconfig the loader picks (tsx started elsewhere used React's).
 * QR codes are not here yet: `qrcode` is not on the merchants allowlist (ROADMAP R4.09).
 *
 * Roadmap: R4.09 · Req: PAY10 · Design: ARCHITECTURE.md §8.5
 */
import { Hono } from 'hono';
import type { ServerEnv } from '../env.js';
import { ARTICLE_PRICE, loadArticles } from './article.js';
import { FILE_PRICE, loadFiles } from './files.js';
import { formatUsdc, payLink } from './paywall.js';

export interface DemoLink {
  title: string;
  path: string;
  /** Base units of USDC (7 decimals). */
  amount: string;
  note: string;
}

export function demoLinks(): DemoLink[] {
  const links: DemoLink[] = [];
  for (const a of loadArticles().values()) {
    links.push({
      title: a.title,
      path: `/article/${a.slug}`,
      amount: ARTICLE_PRICE,
      note: 'auto-pays once you trust the site',
    });
  }
  for (const f of loadFiles().values()) {
    links.push({
      title: f.id,
      path: `/files/${f.id}`,
      amount: FILE_PRICE,
      note: 'above the auto-pay limit: always asks',
    });
  }
  return links;
}

export function indexRoutes(env: ServerEnv, links: DemoLink[] = demoLinks()): Hono {
  const app = new Hono();
  app.get('/', (c) => {
    const origin = new URL(c.req.url).origin;
    return c.html(
      '<!doctype html>' +
        (
          <html lang="en">
            <head>
              <meta charset="utf-8" />
              <meta name="viewport" content="width=device-width, initial-scale=1" />
              <title>Penny demo merchants</title>
              <style>{`
                body { font: 17px/1.5 system-ui, sans-serif; max-width: 46rem; margin: 2rem auto; padding: 0 1rem; color: #1a1a1a; }
                li { margin: 0.9rem 0; }
                .price { font-weight: 600; }
                .note, footer { color: #666; font-size: 0.9rem; }
                a.pay { margin-left: 0.6rem; }
              `}</style>
            </head>
            <body>
              <h1>Penny demo merchants</h1>
              <p>
                Paid pages on <strong>Stellar testnet</strong>, priced in test USDC over HTTP 402
                (x402). Open a link with the Penny extension installed, or use “Pay with Penny” to
                pay from the web app.
              </p>
              <ul>
                {links.map((l) => (
                  <li>
                    <a href={`${origin}${l.path}`}>{l.title}</a>{' '}
                    <span class="price">{formatUsdc(l.amount)} USDC</span>
                    <a class="pay" href={payLink(env.config.pwaOrigin, `${origin}${l.path}`)}>
                      Pay with Penny
                    </a>
                    <div class="note">{l.note}</div>
                  </li>
                ))}
              </ul>
              <p>
                Need test USDC? The web app's “Get test funds” button calls{' '}
                <code>POST /faucet</code> (2 USDC, once per 10 minutes). Service status:{' '}
                <a href={`${origin}/health`}>/health</a>.
              </p>
              <footer>Testnet only. Test USDC has no value. Prices are demo prices.</footer>
            </body>
          </html>
        ).toString(),
    );
  });
  return app;
}
