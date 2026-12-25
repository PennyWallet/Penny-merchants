/**
 * GET /article/:slug : x402, 0.05 USDC, paid to the article merchant's own address.
 * - The paywall (`paywall.ts`) prices it by our configured USDC contract ID (D9).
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
import { Keypair } from '@stellar/stellar-sdk';
import { Hono } from 'hono';
import { html, raw } from 'hono/html';
import { PUBLICATION } from '../content/catalogue.js';
import type { ServerEnv } from '../env.js';
import { formatUsdc, paywall } from './paywall.js';
import { BASE_CSS } from './theme.js';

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

export const ARTICLE_CSS = `
.top { display: flex; justify-content: space-between; align-items: baseline; gap: 0.5rem 1.5rem; flex-wrap: wrap;
  padding-top: 1.25rem; padding-bottom: 0.9rem; }
.wordmark { font: 700 clamp(1.5rem, 3.4vw, 2rem)/1 var(--serif); letter-spacing: -0.03em; }
.top > span:last-child { font: 500 0.95rem/1.3 var(--serif); color: var(--ink-2); }
.paper { max-width: 44rem; padding-top: clamp(2.5rem, 7vw, 5rem); padding-bottom: clamp(3rem, 8vw, 6rem); }
.paid { float: right; margin: -0.1rem 0 0.5rem 1rem; padding: 0.3rem 0.7rem; background: var(--accent);
  color: var(--accent-ink); font: 650 0.92rem/1.2 var(--sans); transform: rotate(-4deg);
  animation: stamp 620ms var(--ease-out) 900ms both; }
h1 { font: 600 clamp(2.5rem, 7vw, 4.5rem)/1 var(--serif); letter-spacing: -0.032em; }
.body { margin-top: clamp(2rem, 5vw, 3rem); font: 400 clamp(1.08rem, 1.6vw, 1.2rem)/1.62 var(--serif); }
.body p + p { margin-top: 1.15em; }
.body p:first-child { font-size: 1.18em; line-height: 1.5; }
.body p:first-child::first-letter { float: left; font-size: 3.4em; line-height: 0.82; font-weight: 700;
  padding: 0.06em 0.09em 0 0; color: var(--accent); }
.body p:last-child::after { content: ""; display: inline-block; width: 0.55em; height: 0.55em; margin-left: 0.4em;
  background: var(--accent); vertical-align: baseline; }
.body p { animation: rise 700ms var(--ease-out) both; }
.body p:nth-child(1) { animation-delay: 220ms; }
.body p:nth-child(2) { animation-delay: 300ms; }
.body p:nth-child(3) { animation-delay: 380ms; }
.body p:nth-child(n + 4) { animation-delay: 460ms; }
.receipt { margin-top: clamp(3rem, 7vw, 4.5rem); background: var(--paper-2); padding: 1.25rem 1.4rem;
  font-size: 0.98rem; animation: rise 700ms var(--ease-out) 560ms both; }
.receipt strong { font-weight: 650; }
`;

export function renderArticle(article: Article) {
  const price = formatUsdc(ARTICLE_PRICE);
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${article.title} · ${PUBLICATION.name}</title>
        <style>
          ${raw(BASE_CSS + ARTICLE_CSS)}
        </style>
      </head>
      <body>
        <header>
          <div class="wrap top">
            <span class="wordmark">${PUBLICATION.name}</span>
            <span>Paid article · ${price} test USDC · Stellar testnet demo</span>
          </div>
          <div class="wrap"><div class="bar in"></div></div>
        </header>
        <main class="wrap paper">
          <h1 class="in" style="--d:120ms">${article.title}</h1>
          <div class="body">${article.paragraphs.map((p) => html`<p>${p}</p>`)}</div>
          <p class="receipt">
            <span class="paid" aria-hidden="true">Paid</span>
            <strong>Your receipt:</strong> ${price} test USDC to ${PUBLICATION.name} on Stellar
            testnet. ${PUBLICATION.name} is a demo publication; test USDC has no value.
          </p>
        </main>
      </body>
    </html>`;
}

export function articleRoutes(
  env: ServerEnv,
  facilitator: FacilitatorClient,
  articles: Map<string, Article> = loadArticles(),
): Hono {
  const payTo = Keypair.fromSecret(env.merchantSecrets.article).publicKey();
  const app = new Hono();
  // Checked before the paywall: nobody is asked to pay for a page that does not exist.
  app.use('/article/:slug', async (c, next) => {
    if (!articles.has(c.req.param('slug'))) return c.notFound();
    await next();
  });
  app.use(
    paywall(env, facilitator, {
      pattern: 'GET /article/:slug',
      amount: ARTICLE_PRICE,
      payTo,
      description: 'Penny demo article',
      mimeType: 'text/html',
    }),
  );
  app.get('/article/:slug', (c) => {
    const article = articles.get(c.req.param('slug'));
    return article === undefined ? c.notFound() : c.html(renderArticle(article));
  });
  return app;
}
