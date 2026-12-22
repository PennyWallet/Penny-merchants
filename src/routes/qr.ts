/**
 * QR codes for the index page (R4.09): each one encodes a "Pay with Penny" link so a phone can open the
 * payment in the web app. Rendered on the server as inline SVG, so the page stays script-free.
 * Dark modules on a light ground: phone cameras read that reliably, even on the dark page.
 *
 * Roadmap: R4.09
 */
import QRCode from 'qrcode';

export async function qrSvg(text: string): Promise<string> {
  return QRCode.toString(text, {
    type: 'svg',
    margin: 1,
    errorCorrectionLevel: 'M',
    color: { dark: '#0e1311', light: '#e9f0eb' },
  });
}
