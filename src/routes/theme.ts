/**
 * Shared look for the demo merchant pages (index, paid article, 402 page): system font stacks only (no
 * remote fonts or assets), CSS-only motion that switches off under `prefers-reduced-motion`, and no
 * script, because the PWA shows paid HTML in a sandboxed iframe with scripts off.
 * Art direction: a printed broadsheet. Serif display type, flat paper and ink, one green accent, a heavy
 * masthead bar in place of hairline rules. The file shop sets the same grid on a dark ledger-green field.
 * Every string here is a constant we wrote; nothing from a request is ever put into these styles.
 *
 * Roadmap: R4.03, R4.05, R4.09 · Design: ARCHITECTURE.md §8.5
 */

export const SERIF =
  '"Iowan Old Style", "Charter", "Bitstream Charter", "Sitka Text", Cambria, Georgia, serif';
export const SANS =
  'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

/** Tokens, reset, focus and motion helpers used by every page. */
export const BASE_CSS = `
:root {
  --paper: #f4f2ed;
  --paper-2: #e9e6df;
  --ink: #161513;
  --ink-2: #4a4843;
  --accent: #11603e;
  --accent-ink: #ffffff;
  --accent-hover: #0b4a2f;
  --ledger: #14211b;
  --ledger-2: #1d2e26;
  --ledger-ink: #f1efe9;
  --ledger-ink-2: #b9c4bd;
  --ledger-accent: #a6dcbc;
  --serif: ${SERIF};
  --sans: ${SANS};
  --margin: clamp(1.25rem, 4.5vw, 3rem);
  --ease-out: cubic-bezier(0.22, 1, 0.36, 1);
  color-scheme: light;
}
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  background: var(--paper);
  color: var(--ink);
  font: 400 1.0625rem/1.55 var(--sans);
  font-kerning: normal;
  text-rendering: optimizeLegibility;
}
h1, h2, h3 { margin: 0; font-weight: 600; text-wrap: balance; }
p { margin: 0; text-wrap: pretty; }
a { color: inherit; text-decoration-thickness: 0.08em; text-underline-offset: 0.18em; }
a:focus-visible, .btn:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 3px;
  border-radius: 1px;
}
code, pre { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 0.9em; }
::selection { background: var(--accent); color: var(--accent-ink); }
.wrap { width: 100%; max-width: 76rem; margin: 0 auto; padding: 0 var(--margin); }
.num { font-variant-numeric: tabular-nums lining-nums; }

.btn {
  display: inline-flex;
  align-items: center;
  gap: 0.55em;
  padding: 0.72rem 1.1rem;
  background: var(--accent);
  color: var(--accent-ink);
  font: 600 0.98rem/1.2 var(--sans);
  text-decoration: none;
  white-space: nowrap;
  transition: background-color 160ms ease, transform 120ms ease;
}
.btn .arrow { display: inline-block; transition: transform 220ms var(--ease-out); }
.btn:hover { background: var(--accent-hover); }
.btn:hover .arrow { transform: translateX(0.25em); }
.btn:active { transform: translateY(1px) scale(0.985); }

.link {
  text-decoration-line: underline;
  text-decoration-color: color-mix(in srgb, currentColor 35%, transparent);
  transition: text-decoration-color 160ms ease;
}
.link:hover { text-decoration-color: currentColor; }

.bar { height: 6px; background: var(--ink); transform-origin: left center; }

@keyframes rise { from { opacity: 0; transform: translateY(22px); } to { opacity: 1; transform: none; } }
@keyframes fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes draw { from { transform: scaleX(0); } to { transform: scaleX(1); } }
@keyframes stamp {
  0% { opacity: 0; transform: scale(1.35) rotate(-4deg); }
  60% { opacity: 1; transform: scale(0.96) rotate(-4deg); }
  100% { opacity: 1; transform: scale(1) rotate(-4deg); }
}
.in { animation: rise 700ms var(--ease-out) both; animation-delay: var(--d, 0ms); }
.bar.in { animation-name: draw; animation-duration: 900ms; }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 1ms !important;
    animation-delay: 0ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 1ms !important;
  }
}
`;
