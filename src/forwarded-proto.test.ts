import { describe, expect, it } from 'vitest';
import { withForwardedProto } from './forwarded-proto.js';

describe('withForwardedProto', () => {
  it('upgrades the URL when the proxy says https', () => {
    const r = withForwardedProto(
      new Request('http://shop.test/article/a?x=1', { headers: { 'x-forwarded-proto': 'https' } }),
    );
    expect(r.url).toBe('https://shop.test/article/a?x=1');
    expect(r.headers.get('x-forwarded-proto')).toBe('https');
  });

  it('leaves the request alone without the header or with http', () => {
    const plain = new Request('http://localhost:8787/');
    expect(withForwardedProto(plain)).toBe(plain);
    const http = new Request('http://shop.test/', { headers: { 'x-forwarded-proto': 'http' } });
    expect(withForwardedProto(http)).toBe(http);
  });

  it('keeps the method and body of a POST', async () => {
    const r = withForwardedProto(
      new Request('http://shop.test/rpc', {
        method: 'POST',
        headers: { 'x-forwarded-proto': 'https', 'content-type': 'application/json' },
        body: '{"a":1}',
      }),
    );
    expect(r.url).toBe('https://shop.test/rpc');
    expect(r.method).toBe('POST');
    expect(await r.text()).toBe('{"a":1}');
  });
});
