# Hello, paid web

You just paid 0.05 USDC for this page, on Stellar testnet, without typing a card number or signing up.

Your first request got back HTTP 402 Payment Required, with an x402 price tag attached. Penny read the price, checked it against your limits, signed one payment with this device's key, and sent the request again. That second request carried the payment. The server settled it on-chain, then sent you this article.

The first time you visit a site, Penny asks before it pays. Once you trust the site, small amounts like this one go through without a prompt. Anything above the auto-pay limit (0.10 USDC unless you change it) always asks.

Your daily cap lives on-chain, in your smart account's spending-limit policy. Penny refuses a payment that would go over it, and the chain would reject one anyway. Even a compromised device could not spend past the cap.
