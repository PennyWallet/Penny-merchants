import { describe, expect, it } from 'vitest';
import { VALID } from '../test/test-env.js';
import { parseServerEnv } from './env.js';
import { createApp } from './server.js';

const env = parseServerEnv(VALID);
const app = createApp(env);
const PWA = env.config.pwaOrigin;

describe('CORS on paid routes (PWA /pay?url=)', () => {
  it.each(['/article/hello-paid-web', '/files/paid-web-sample.csv', '/ai/answer'])(
    'preflight from the PWA may send either payment header on GET %s',
    async (path) => {
      const res = await app.request(path, {
        method: 'OPTIONS',
        headers: {
          Origin: PWA,
          'Access-Control-Request-Method': 'GET',
          'Access-Control-Request-Headers': 'authorization, payment-signature',
        },
      });
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe(PWA);
      const allowed = res.headers.get('Access-Control-Allow-Headers')?.toLowerCase();
      expect(allowed).toContain('payment-signature');
      expect(allowed).toContain('authorization');
      expect(res.headers.get('Access-Control-Allow-Methods')).toBe('GET');
    },
  );

  it('exposes the x402 and MPP headers to the PWA', async () => {
    const res = await app.request('/article/no-such-article', { headers: { Origin: PWA } });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(PWA);
    const exposed = res.headers.get('Access-Control-Expose-Headers') ?? '';
    for (const h of [
      'PAYMENT-REQUIRED',
      'PAYMENT-RESPONSE',
      'WWW-Authenticate',
      'Payment-Receipt',
      'Content-Disposition',
    ])
      expect(exposed).toContain(h);
  });

  it('gives other origins nothing', async () => {
    const res = await app.request('/article/hello-paid-web', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'GET' },
    });
    expect(res.headers.get('Access-Control-Allow-Origin')).not.toBe('https://evil.example');
  });
});
