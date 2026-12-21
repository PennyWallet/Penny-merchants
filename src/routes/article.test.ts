/**
 * GET /article/:slug: 404 before any paywall for unknown slugs, a 402 that names our USDC contract,
 * price and article merchant, and escaped rendering. No testnet: payment itself is the testnet run (R4.03).
 *
 * Roadmap: R4.03 · Req: M1
 */
import { decodePaymentRequiredHeader } from '@x402/core/http';
import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { VALID } from '../../test/test-env.js';
import { parseServerEnv } from '../env.js';
import { createFacilitator } from '../facilitator.js';
import {
  ARTICLE_PRICE,
  articleRoutes,
  loadArticles,
  parseArticle,
  renderArticle,
} from './article.js';

const env = parseServerEnv(VALID);
const app = () => articleRoutes(env, createFacilitator(env).client);

describe('GET /article/:slug', () => {
  it('ships the demo articles, each with a title and text', () => {
    const articles = loadArticles();
    expect([...articles.keys()].sort()).toEqual(['hello-paid-web', 'why-402']);
    for (const a of articles.values()) {
      expect(a.title).not.toBe(a.slug);
      expect(a.paragraphs.length).toBeGreaterThan(0);
    }
  });

  it('asks for 0.05 USDC by our USDC contract ID, paid to the article merchant', async () => {
    const res = await app().request('/article/hello-paid-web');
    expect(res.status).toBe(402);
    const header = res.headers.get('PAYMENT-REQUIRED');
    expect(header).not.toBeNull();
    const required = decodePaymentRequiredHeader(header ?? '');
    expect(required.accepts).toHaveLength(1);
    expect(required.accepts[0]).toMatchObject({
      scheme: 'exact',
      network: 'stellar:testnet',
      amount: ARTICLE_PRICE,
      asset: env.config.usdcSac,
      payTo: Keypair.fromSecret(env.merchantSecrets.article).publicKey(),
    });
  });

  it('a browser without Penny gets our 402 page with a Pay with Penny link, not the library default', async () => {
    const res = await app().request('http://localhost:8787/article/hello-paid-web', {
      headers: { Accept: 'text/html', 'User-Agent': 'Mozilla/5.0' },
    });
    expect(res.status).toBe(402);
    const page = await res.text();
    expect(page).toContain('0.05 test USDC');
    expect(page).toContain(
      `href="${env.config.pwaOrigin}/pay?url=http%3A%2F%2Flocalhost%3A8787%2Farticle%2Fhello-paid-web"`,
    );
    expect(page).not.toContain('@x402/paywall');
  });

  it('returns 404 without a paywall for an unknown or path-like slug', async () => {
    for (const path of ['/article/nope', '/article/..%2Fenv', '/article/hello-paid-web.md']) {
      const res = await app().request(path);
      expect(res.status, path).toBe(404);
      expect(res.headers.get('PAYMENT-REQUIRED'), path).toBeNull();
    }
  });

  it('a non-GET request is not offered a payment', async () => {
    const res = await app().request('/article/hello-paid-web', { method: 'POST' });
    expect(res.headers.get('PAYMENT-REQUIRED')).toBeNull();
    expect(res.status).toBe(404);
  });

  it('escapes article text when rendering', async () => {
    const out = String(
      await renderArticle({
        slug: 'x',
        title: '<b>T</b>',
        paragraphs: ['<script>alert(1)</script>'],
      }),
    );
    expect(out).not.toContain('<script>');
    expect(out).toContain('&lt;script&gt;');
    expect(out).toContain('&lt;b&gt;T&lt;/b&gt;');
  });

  it('parses the Markdown subset', () => {
    expect(parseArticle('s', '# T\n\nOne\nline.\n\n  Two  \n')).toEqual({
      slug: 's',
      title: 'T',
      paragraphs: ['One line.', 'Two'],
    });
    expect(parseArticle('s', 'No title')).toEqual({
      slug: 's',
      title: 's',
      paragraphs: ['No title'],
    });
  });
});
