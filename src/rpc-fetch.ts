/**
 * Repeats reads from Stellar's shared testnet services when the connection drops (Decision.md D42).
 * It wraps the server's `fetch`, because the Stellar SDK and the x402 library make their own calls, and the SDK
 * reports a dropped account lookup as "Account not found", so callers can't tell the difference.
 *
 * Only reads are repeated. `sendTransaction` passes through once: whoever sends must check the chain before
 * deciding (chain-calls.ts does; Penny's client does after a facilitator's answer, D32).
 *
 * One read is cut short instead: the x402 library asks Horizon for ledger times in every payment check and falls
 * back without them, and three 8 s tries there, twice a payment, made buyers wait (Decision.md T34).
 *
 * Roadmap: R9.49, R9.90 · Design: ARCHITECTURE.md §8.5
 */
import { limitLedgerTimesWait, type PennyConfig } from '@penny/core';

type Fetch = typeof fetch;

const TRIES = 3;
/** Without it a dead connection can hang for a minute. */
const TRY_TIMEOUT_MS = 8_000;
/** For all tries together. Short, because a payment check asks twice and can do without the answer. */
const LEDGER_TIMES_MS = 1_000;

const overloaded = (status: number) => status === 429 || status >= 500;

async function isRead(req: Request): Promise<boolean> {
  if (req.method === 'GET') return true;
  try {
    const call: unknown = await req.clone().json();
    // One JSON-RPC call; a batch or anything unreadable is left alone.
    return (
      typeof call === 'object' &&
      call !== null &&
      'method' in call &&
      typeof call.method === 'string' &&
      call.method !== 'sendTransaction'
    );
  } catch {
    return false;
  }
}

/** `services`: the RPC and Horizon URLs. Calls to any other origin are untouched. */
export function retryingFetch(
  real: Fetch,
  services: readonly string[],
  { delayMs = 300, timeoutMs = TRY_TIMEOUT_MS } = {},
): Fetch {
  const origins = new Set(services.map((s) => new URL(s).origin));
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!URL.canParse(url) || !origins.has(new URL(url).origin)) return real(input, init);
    const req = new Request(input, init);
    if (!(await isRead(req))) return real(req);
    for (let attempt = 1; ; attempt++) {
      const last = attempt === TRIES;
      try {
        const signal = AbortSignal.any([req.signal, AbortSignal.timeout(timeoutMs)]);
        const res = await real(req.clone(), { signal });
        if (!overloaded(res.status) || last) {
          // Read it all here, so an answer cut off half way is repeated too.
          const body = await res.arrayBuffer();
          const headers = new Headers(res.headers);
          headers.delete('content-encoding');
          headers.delete('content-length');
          return new Response(body.byteLength === 0 ? null : body, {
            status: res.status,
            statusText: res.statusText,
            headers,
          });
        }
        await res.body?.cancel();
      } catch (e) {
        if (last || req.signal.aborted) throw e;
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs * attempt));
    }
  };
}

/** Called once by each server entry, before anything talks to Stellar. */
export function repeatDroppedReads({
  rpcUrl,
  horizonUrl,
}: Pick<PennyConfig, 'rpcUrl' | 'horizonUrl'>): void {
  globalThis.fetch = retryingFetch(globalThis.fetch, [rpcUrl, horizonUrl]);
  limitLedgerTimesWait(horizonUrl, LEDGER_TIMES_MS);
}
