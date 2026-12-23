/**
 * What one of our own accounts did recently, read from Horizon testnet. The faucet and /relay use the chain as
 * their shared memory: on Vercel (D25) each server instance has its own in-memory limits, but every instance
 * sees the same account history. No database needed (D6).
 *
 * Horizon shows an operation a few seconds after it happened, so the in-memory limits stay as the first gate.
 *
 * Roadmap: R9.18 · Design: Decision.md D29
 */
import { z } from 'zod';

const page = z.object({
  _embedded: z.object({
    records: z.array(
      z.object({
        created_at: z.iso.datetime(),
        transaction_successful: z.boolean(),
        // Horizon sends null when the operation moved no asset.
        asset_balance_changes: z
          .array(
            z.object({ type: z.string(), from: z.string().optional(), to: z.string().optional() }),
          )
          .nullish(),
      }),
    ),
  }),
});

export interface AccountOperation {
  at: number;
  successful: boolean;
  /** Accounts and contracts this account sent an asset to in the operation. */
  paid: string[];
}

/** Newest first, failed ones included. Throws if Horizon doesn't answer. */
export async function recentOperations(
  horizonUrl: string,
  account: string,
  limit: number,
  fetcher: typeof fetch = fetch,
): Promise<AccountOperation[]> {
  const url = new URL(`${horizonUrl.replace(/\/$/, '')}/accounts/${account}/operations`);
  url.search = new URLSearchParams({
    order: 'desc',
    limit: String(limit),
    include_failed: 'true',
  }).toString();
  const res = await fetcher(url, { signal: AbortSignal.timeout(5_000) });
  if (!res.ok) throw new Error(`Horizon answered ${res.status}`);
  return page.parse(await res.json())._embedded.records.map((r) => ({
    at: Date.parse(r.created_at),
    successful: r.transaction_successful,
    paid: (r.asset_balance_changes ?? []).flatMap((c) =>
      c.type === 'transfer' && c.from === account && c.to !== undefined ? [c.to] : [],
    ),
  }));
}
