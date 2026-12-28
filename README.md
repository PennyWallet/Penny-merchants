# penny-merchants

The demo shops and helper services of [Penny](https://github.com/PennyWallet/Penny), a wallet that pays HTTP 402 Payment Required requests (x402 and MPP) in USDC on Stellar testnet. It's one small server, built with Hono.

Live (testnet): https://penny-shops.vercel.app · Status: https://penny-shops.vercel.app/health

| Route                 | What it is                                                     | Price                |
| --------------------- | -------------------------------------------------------------- | -------------------- |
| `/article/:slug`      | An article, x402                                               | 0.05 USDC            |
| `/ai/answer`          | An answer, MPP. Written in advance; no AI runs                 | 0.02 USDC            |
| `/files/:id`          | A file, x402                                                   | 0.25 USDC            |
| `/drain`, `/drain/:n` | A greedy site, to show Penny stopping it                       | Free, then 0.09 each |
| `POST /faucet`        | 2 test USDC for a Penny wallet; 30 claims an hour for everyone | Free                 |
| `POST /relay`         | Pays network fees for creating wallets and changing devices    | Free                 |
| `/facilitator/*`      | Checks and settles x402 payments, also for other testnet shops | Free                 |
| `POST /rpc`           | Passes the live web app's calls to Stellar                     | Free                 |
| `GET /health`         | Says which service is down                                     | Free                 |

These are demo shops with no real publisher behind them.

To charge for your own page, follow the [seller guide](https://github.com/PennyWallet/Penny/blob/main/docs/accept-penny.md). You don't need this repo.

## Good to know

- `/relay` pays fees but never authorizes anything. It accepts only Penny wallets, and only requests signed by their own address ([Decision D24](https://github.com/PennyWallet/Penny/blob/main/Decision.md)).
- When `/relay` adds a terminal limited to approved sellers, it also pays that terminal's storage rent 90 days ahead. Otherwise the rent lands on its first payment, and on later ones after a quiet day or two, and shops with the x402 library's default fee limit refuse a payment that dear ([Decision D48](https://github.com/PennyWallet/Penny/blob/main/Decision.md)).
- On the live site, each visitor can make 10 `/relay` requests and 300 `/rpc` calls a minute, so one visitor can't use up everyone's share.
- Dropped calls to Stellar's shared test servers are repeated, but a payment is never signed twice. If the result is unknown, it says so ([Decision D42](https://github.com/PennyWallet/Penny/blob/main/Decision.md)).
- All copies of this server pay network fees from one account, and Stellar takes one transaction at a time from an account. Buyers who pay at the same moment wait for each other, about 6 seconds each. If two copies clash, the payment that lost its place is settled again, never charged twice ([Decision D49](https://github.com/PennyWallet/Penny/blob/main/Decision.md)).
- MPP works for smart-account wallets here because this server settles it with its own facilitator. Shops on Stellar's official MPP package still refuse them.
- Keys live only on the server: in the hub's `.env` locally, and in Vercel's settings for the live site.

## Working on it

This repo is a git submodule of the hub, mounted at `apps/merchants/`. It can't be built on its own: it needs the hub's workspace, lockfile and settings.

```bash
git clone --recurse-submodules https://github.com/PennyWallet/Penny.git
cd Penny
pnpm install
pnpm run setup   # testnet accounts and .env, a minute or two
pnpm demo        # shops on :8787, web app on :5173, and the extension build
```

Tests: `pnpm --filter @penny/merchants test`. Only this server: `pnpm --filter @penny/merchants dev`.

Before you open a pull request, run `pnpm typecheck && pnpm lint && pnpm test` in the hub. Commit messages here must name a [roadmap](https://github.com/PennyWallet/Penny/blob/main/ROADMAP.md) task ID, such as `R4.03`. The rules for people and AI agents are in the hub: [CONTRIBUTING](https://github.com/PennyWallet/Penny/blob/main/CONTRIBUTING.md), [AGENTS](https://github.com/PennyWallet/Penny/blob/main/AGENTS.md) and [Constraints](https://github.com/PennyWallet/Penny/blob/main/Constraints.md).

Penny is testnet only and unaudited. Never commit secrets.

## Licence

MIT, see [LICENSE](LICENSE).
