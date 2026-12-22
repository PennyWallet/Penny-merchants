/**
 * Behind Vercel's proxy the function sees plain http, so `c.req.url` said `http://penny-shops.vercel.app/…`.
 * Every URL the shops build from it (the index's pay links and QR codes, the x402 `resource.url`) then
 * pointed at http, which an https wallet page can't fetch (mixed content). Vercel terminates TLS and sets
 * `x-forwarded-proto`; only the Vercel entry uses this, so a local server never trusts the header.
 *
 * Roadmap: R4.09, R9.10 · Design: Decision.md D25
 */
type BodyInit = RequestInit & { duplex?: 'half' };

export function withForwardedProto(req: Request): Request {
  if (req.headers.get('x-forwarded-proto') !== 'https') return req;
  const url = new URL(req.url);
  if (url.protocol === 'https:') return req;
  url.protocol = 'https:';
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  const init: BodyInit = {
    method: req.method,
    headers: req.headers,
    signal: req.signal,
    ...(hasBody ? { body: req.body, duplex: 'half' } : {}),
  };
  return new Request(url, init);
}
