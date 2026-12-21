/**
 * The demo merchants' own identities and the one-line descriptions on the index page. The merchants
 * stand in for independent websites, so they carry their own names, not Penny's: "Small Change" (a small
 * online publication, the article merchant) and "Countinghouse" (a data-file shop, the files merchant).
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

/** Index-page descriptions, keyed by article slug or file id. Missing keys show no description. */
export const BLURBS: Record<string, string> = {
  'hello-paid-web': 'What happened, step by step, when you paid for this page.',
  'why-402': 'A status code reserved in 1997, and why it finally has a use.',
  'paid-web-sample.csv': 'Every demo route with its protocol, its price and when Penny asks first.',
  'stellar-testnet-cheatsheet.txt':
    'The testnet facts these demos depend on: passphrase, decimals, trustlines.',
};
