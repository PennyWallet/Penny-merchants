import { describe, expect, it } from 'vitest';
import { qrSvg } from './qr.js';

describe('qrSvg', () => {
  it('returns a standalone SVG with dark modules on a light ground', async () => {
    const svg = await qrSvg(
      'https://penny-wallet-app.vercel.app/pay?url=https%3A%2F%2Fshop.test%2Farticle%2Fa',
    );
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('#0e1311');
    expect(svg).toContain('#e9f0eb');
    expect(svg).not.toContain('<script');
  });

  it('encodes different links differently', async () => {
    expect(await qrSvg('https://a.test/pay?url=1')).not.toBe(
      await qrSvg('https://a.test/pay?url=2'),
    );
  });
});
