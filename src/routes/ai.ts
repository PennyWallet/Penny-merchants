/**
 * GET /ai/answer?q= : MPP charge, 0.02 USDC, paid to the AI merchant. The answers are written in advance and
 * every response says so; no model runs here.
 * - The official MPP library (`mppx`) writes the challenge, checks that a credential answers a challenge we
 *   signed for this price, and writes the receipt. The charge schema is `@stellar/mpp`'s.
 * - `@stellar/mpp` 0.7.1's own server refuses smart-account payers and fails on our SDK, so `verify` hands the
 *   signed transaction to our facilitator (D23, D38), which checks payer, payee, amount and asset, and settles.
 * - No replay store is needed: the signature's nonce is spent on-chain, so a second use fails there.
 * - If the transaction was sent but its result isn't known, the answer is 502, never a new price: a 402 would
 *   tell the payer that nothing was paid.
 *
 * Roadmap: R4.04 · Req: M2 · Design: ARCHITECTURE.md §8.5, Decision.md D38
 */
import { charge } from '@stellar/mpp/charge';
import { Keypair } from '@stellar/stellar-sdk';
import type { FacilitatorClient } from '@x402/core/server';
import { Hono } from 'hono';
import { html, raw } from 'hono/html';
import { Errors, Method, Receipt } from 'mppx';
import { Mppx } from 'mppx/server';
import { ANSWER_SHOP } from '../content/catalogue.js';
import type { ServerEnv } from '../env.js';
import { ARTICLE_CSS } from './article.js';
import { formatUsdc, paywallHtml } from './paywall.js';
import { BASE_CSS } from './theme.js';

/** 0.02 USDC in base units (7 decimals). */
export const ANSWER_PRICE = '200000';
const MAX_QUESTION = 200;
/** How long a signed transfer may stay valid: the facilitator's upper bound, as on the x402 routes. */
const SETTLE_TIMEOUT_SECONDS = 300;
export const NOTE = 'Demo answer, written in advance. No AI model was used.';

export interface Answer {
  question: string;
  answer: string;
}

const HTTP_402: Answer = {
  question: 'What is HTTP 402?',
  answer:
    'A web status code that means "payment required". It was reserved in the 1990s and went mostly unused. Now a server can send it with a price, and a wallet can pay and ask again.',
};
/** First match wins; anything else gets the first question's answer. */
const ANSWERS: ReadonlyArray<{ match: RegExp; reply: Answer }> = [
  {
    match: /\bmpp\b|machine payments/i,
    reply: {
      question: 'What is MPP?',
      answer:
        'The Machine Payments Protocol. The server sends a payment challenge in the WWW-Authenticate header, the client answers it in the Authorization header, and a receipt comes back with the page. You just used it.',
    },
  },
  {
    match: /\bx402\b/i,
    reply: {
      question: 'What is x402?',
      answer:
        'A way to pay for a web request with HTTP 402. The server lists what it accepts, the client sends a signed payment in a header, and a facilitator checks and settles it.',
    },
  },
  {
    match: /\blimit|\bcap\b|\bbudget/i,
    reply: {
      question: 'What stops an agent from spending too much?',
      answer:
        'With Penny, a daily limit stored in the smart account on Stellar. A payment over the limit is refused by the network, even if the program that asked for it is broken.',
    },
  },
];

export function answerFor(question: string): Answer {
  return ANSWERS.find((a) => a.match.test(question))?.reply ?? HTTP_402;
}

export function renderAnswer({ question, answer }: Answer) {
  const price = formatUsdc(ANSWER_PRICE);
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${question} · ${ANSWER_SHOP.name}</title>
        <style>
          ${raw(BASE_CSS + ARTICLE_CSS)}
        </style>
      </head>
      <body>
        <header>
          <div class="wrap top">
            <span class="wordmark">${ANSWER_SHOP.name}</span>
            <span>Paid answer · ${price} test USDC · Stellar testnet demo</span>
          </div>
          <div class="wrap"><div class="bar in"></div></div>
        </header>
        <main class="wrap paper">
          <h1 class="in" style="--d:120ms">${question}</h1>
          <div class="body"><p>${answer}</p></div>
          <p class="receipt">
            <span class="paid" aria-hidden="true">Paid</span>
            <strong>Your receipt:</strong> ${price} test USDC to ${ANSWER_SHOP.name} on Stellar
            testnet, paid with MPP. ${NOTE}
          </p>
        </main>
      </body>
    </html>`;
}

export function aiRoutes(env: ServerEnv, facilitator: FacilitatorClient): Hono {
  const app = new Hono();
  const secretKey = env.mppSecretKey;
  if (secretKey === undefined) {
    app.get('/ai/answer', (c) =>
      c.json({ error: 'off', message: 'MPP_SECRET_KEY is not set. Run `pnpm run setup`.' }, 503),
    );
    return app;
  }
  const { network, usdcSac, pwaOrigin, merchantsOrigin } = env.config;
  const payTo = Keypair.fromSecret(env.merchantSecrets.ai).publicKey();

  /** One charge handler per request, so `onUnconfirmed` can only ever speak about this request. */
  const chargeFor = (onUnconfirmed: (tx: string) => void) =>
    Mppx.create({
      secretKey,
      realm: new URL(merchantsOrigin).host,
      methods: [
        Method.toServer(charge, {
          defaults: { currency: usdcSac, recipient: payTo },
          request: ({ request }) => ({
            ...request,
            methodDetails: { network, feePayer: true, credentialTypes: ['transaction'] },
          }),
          async verify({ credential }) {
            const { payload } = credential;
            if (payload.type !== 'transaction')
              throw new Errors.VerificationFailedError({ reason: 'send a signed transaction' });
            // Our own price, payee and asset: never the ones the credential echoes back.
            const accepted = {
              scheme: 'exact',
              network,
              asset: usdcSac,
              amount: ANSWER_PRICE,
              payTo,
              maxTimeoutSeconds: SETTLE_TIMEOUT_SECONDS,
              extra: { areFeesSponsored: true },
            };
            const settled = await facilitator
              .settle(
                { x402Version: 2, accepted, payload: { transaction: payload.transaction } },
                accepted,
              )
              .catch((e: unknown) => {
                // It may have been sent before the failure: never answer that with a new price.
                onUnconfirmed('');
                throw e;
              });
            if (!settled.success) {
              if (settled.transaction !== '') onUnconfirmed(settled.transaction);
              throw new Errors.VerificationFailedError({
                reason: settled.errorReason ?? 'payment refused',
              });
            }
            return Receipt.from({
              method: 'stellar',
              reference: settled.transaction,
              status: 'success',
              timestamp: new Date().toISOString(),
            });
          },
        }),
      ],
    }).charge({ amount: ANSWER_PRICE, description: 'Penny demo answer' });

  app.get('/ai/answer', async (c) => {
    const question = c.req.query('q') ?? '';
    // Refused before any price is quoted.
    if (question.length > MAX_QUESTION)
      return c.json(
        { error: 'question_too_long', message: `At most ${MAX_QUESTION} characters.` },
        400,
      );

    const wantsPage = (c.req.header('Accept') ?? '').includes('text/html');
    let unconfirmed: string | undefined;
    const result = await chargeFor((tx) => (unconfirmed = tx))(c.req.raw);
    if (result.status === 402) {
      if (unconfirmed !== undefined)
        return c.json(
          {
            error: 'payment_unconfirmed',
            ...(unconfirmed === '' ? {} : { transaction: unconfirmed }),
          },
          502,
        );
      if (!wantsPage) return result.challenge;
      const headers = new Headers(result.challenge.headers);
      headers.set('Content-Type', 'text/html; charset=UTF-8');
      headers.delete('Content-Length');
      const page = { resource: c.req.url, protocol: 'MPP', amount: ANSWER_PRICE, payTo } as const;
      return new Response(paywallHtml(pwaOrigin, page), { status: 402, headers });
    }
    const reply = answerFor(question);
    return result.withReceipt(
      wantsPage ? await c.html(renderAnswer(reply)) : c.json({ ...reply, note: NOTE }),
    );
  });
  return app;
}
