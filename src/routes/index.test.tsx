/**
 * GET / : every demo route is linked from the request's own origin, with a Pay with Penny link to the
 * PWA's /pay; prices are formatted without floats; values are escaped.
 *
 * Roadmap: R4.09 · Req: PAY10
 */
import { describe, expect, it } from 'vitest';
import { VALID } from '../../test/test-env.js';
import { parseServerEnv } from '../env.js';
import { demoLinks, indexRoutes } from './index.js';
import { formatUsdc, payLink } from './paywall.js';

const env = parseServerEnv(VALID);

describe('GET /', () => {
  it('links every article and file, from the origin the page was opened on', async () => {
    const res = await indexRoutes(env).request('http://192.168.1.20:8787/');
    expect(res.status).toBe(200);
    const page = await res.text();
    for (const l of demoLinks()) {
      expect(page).toContain(`href="http://192.168.1.20:8787${l.path}"`);
      const pay = payLink(env.config.pwaOrigin, `http://192.168.1.20:8787${l.path}`);
      expect(page).toContain(`href="${pay.replaceAll('&', '&amp;')}"`);
    }
    expect(page).toContain('href="http://192.168.1.20:8787/drain"');
    expect(page).toContain('Testnet only');
  });

  it('builds payment links to the PWA /pay with the resource URL encoded', () => {
    expect(payLink('http://localhost:5173', 'http://h:8787/files/a.txt?x=1&y=2')).toBe(
      'http://localhost:5173/pay?url=http%3A%2F%2Fh%3A8787%2Ffiles%2Fa.txt%3Fx%3D1%26y%3D2',
    );
  });

  it('formats prices from base units without floats', () => {
    expect(formatUsdc('500000')).toBe('0.05');
    expect(formatUsdc('2500000')).toBe('0.25');
    expect(formatUsdc('20000000')).toBe('2.00');
    expect(formatUsdc('1')).toBe('0.0000001');
  });

  it('has a tab icon', async () => {
    const res = await indexRoutes(env).request('/favicon.ico');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/svg+xml');
    expect(await res.text()).toMatch(/^<svg /);
  });

  it('escapes link titles', async () => {
    const res = await indexRoutes(env, [
      { title: '<script>x</script>', path: '/article/a', amount: '1', note: '"q"' },
    ]).request('/');
    const page = await res.text();
    expect(page).not.toContain('<script>x');
    expect(page).toContain('&lt;script&gt;');
  });
});
