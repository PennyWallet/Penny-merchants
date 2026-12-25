/**
 * The demo merchants' own identities and the one-line descriptions on the index page. The merchants
 * stand in for independent websites, so they carry their own names, not Penny's: "Small Change" (a small
 * online publication, the article merchant), "Countinghouse" (a data-file shop, the files merchant), "Short Answer"
 * (the AI merchant, paid with MPP) and "Nickel and
 * Dime" (the greedy site of the limits demo, R4.11).
 *
 * Roadmap: R4.09 · Design: ARCHITECTURE.md §8.5
 */

export interface Shop {
  name: string;
  /** One sentence saying what the shop sells. */
  tagline: string;
}

export const PUBLICATION: Shop = {
  name: 'Small Change',
  tagline: 'Short essays about the paid web, sold one article at a time.',
};

export const FILE_SHOP: Shop = {
  name: 'Countinghouse',
  tagline: 'Small data files, sold one download at a time.',
};

export const ANSWER_SHOP: Shop = {
  name: 'Short Answer',
  tagline: 'One question, one short answer, sold by the request.',
};

/** The greedy site of the limits demo (`/drain`). */
export const GREEDY_SITE: Shop = {
  name: 'Nickel and Dime',
  tagline: 'Charges you again every second, to show Penny stopping it.',
};

/** Index-page descriptions, keyed by article slug or file id. Missing keys show no description. */
export const BLURBS: Record<string, string> = {
  'hello-paid-web': 'What happened, step by step, when you paid for this page.',
  'why-402': 'A status code reserved in 1997, and why it finally has a use.',
  answer:
    'Ask what HTTP 402, MPP, x402 or a spending limit is. The replies are written in advance.',
  'paid-web-sample.csv': 'Every demo route with its protocol, its price and when Penny asks first.',
  'stellar-testnet-cheatsheet.txt':
    'The testnet facts these demos depend on: passphrase, decimals, trustlines.',
};
