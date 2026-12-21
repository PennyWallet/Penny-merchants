/**
 * GET /article/:slug : x402, 0.05 USDC, paid to the article merchant's own address.
 * - The price names our configured USDC contract ID explicitly (assets match by contract ID, D9), never
 *   the library's default asset.
 * - Unknown slugs get a 404 BEFORE any payment is asked for; slugs are looked up in a map built at
 *   startup, so a request can never name a file path.
 * - Article text is rendered through Hono's `html` helper, which escapes every value.
 *
 * Roadmap: R4.03 · Req: M1 · Design: ARCHITECTURE.md §8.5
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FacilitatorClient } from '@x402/core/server';
import { paymentMiddleware, x402ResourceServer } from '@x402/hono';
import { ExactStellarScheme } from '@x402/stellar/exact/server';
import { Keypair } from '@stellar/stellar-sdk';
import { Hono } from 'hono';
import { html } from 'hono/html';
import type { ServerEnv } from '../env.js';

/** 0.05 USDC in base units (7 decimals). */
export const ARTICLE_PRICE = '500000';
const ARTICLES_DIR = fileURLToPath(new URL('../content/articles/', import.meta.url));
const SLUG = /^[a-z0-9-]+$/;

export interface Article {
  slug: string;
  title: string;
  paragraphs: string[];
}

/** A tiny Markdown subset: a `# Title` line, then paragraphs separated by blank lines. */
export function parseArticle(slug: string, markdown: string): Article {
  const blocks = markdown
    .split(/\r?\n\s*\r?\n/)
    .map((b) => b.replace(/\s*\r?\n\s*/g, ' ').trim())
    .filter((b) => b !== '');
  const first = blocks[0] ?? '';
  const title = first.startsWith('# ') ? first.slice(2).trim() : slug;
  return { slug, title, paragraphs: first.startsWith('# ') ? blocks.slice(1) : blocks };
}

export function loadArticles(dir: string = ARTICLES_DIR): Map<string, Article> {
  const articles = new Map<string, Article>();
  for (const file of readdirSync(dir)) {
    const slug = file.replace(/\.md$/, '');
    if (slug === file || !SLUG.test(slug)) continue;
    articles.set(slug, parseArticle(slug, readFileSync(join(dir, file), 'utf8')));
  }
  return articles;
}

export function renderArticle(article: Article) {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${article.title} · Penny demo</title>
        <style>
          body {
            font:
              18px/1.6 system-ui,
              sans-serif;
            max-width: 40rem;
            margin: 3rem auto;
            padding: 0 1rem;
            color: #1a1a1a;
          }
          .paid {
            font-size: 0.85rem;
            color: #4a6;
          }
        </style>
      </head>
      <body>
        <p class="paid">Paid article · 0.05 USDC · Stellar testnet demo</p>
        <h1>${article.title}</h1>
        ${article.paragraphs.map((p) => html`<p>${p}</p>`)}
      </body>
    </html>`;
}

export function articleRoutes(
  env: ServerEnv,
  facilitator: FacilitatorClient,
  articles: Map<string, Article> = loadArticles(),
): Hono {
  const { config } = env;
  const payTo = Keypair.fromSecret(env.merchantSecrets.article).publicKey();
  const resourceServer = new x402ResourceServer(facilitator).register(
    config.network,
    new ExactStellarScheme(),
  );
  const app = new Hono();
  // Checked before the paywall: nobody is asked to pay for a page that does not exist.
  app.use('/article/:slug', async (c, next) => {
    if (!articles.has(c.req.param('slug'))) return c.notFound();
    await next();
  });
  app.use(
    paymentMiddleware(
      {
        'GET /article/:slug': {
          accepts: [
            {
              scheme: 'exact',
              price: { asset: config.usdcSac, amount: ARTICLE_PRICE },
              network: config.network,
              payTo,
            },
          ],
          description: 'Penny demo article',
          mimeType: 'text/html',
        },
      },
      resourceServer,
    ),
  );
  app.get('/article/:slug', (c) => {
    const article = articles.get(c.req.param('slug'));
    return article === undefined ? c.notFound() : c.html(renderArticle(article));
  });
  return app;
}
