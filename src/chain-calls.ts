/**
 * Sends one transaction and waits for it, through dropped connections (Decision.md D42). Dropped reads are
 * already repeated underneath (rpc-fetch.ts); a send is repeated only here, where the chain is checked after.
 * Nothing here signs: a transaction is signed once by the caller, and only that exact transaction is resent.
 * The network accepts one transaction hash once, so sending it again can't pay twice.
 *
 * Several servers share one fee account, and a transaction needs the account's next number. When two servers use
 * the same number, only one of the transactions can land. The other is `taken`, and `retryWhenTaken` lets the
 * caller build a new one (Decision.md D49).
 *
 * Roadmap: R9.49, R9.91 · Design: ARCHITECTURE.md §8.5
 */
import { Keypair, rpc, xdr, type Transaction } from '@stellar/stellar-sdk';

/** For a send with no answer; without it a dead connection can hang for a minute. */
export const RPC_TIMEOUT_MS = 30_000;
const SENDS = 3;
const POLLS = 30;
/** No new try starts later than this: the live site cuts a request off at 60 s. */
const TRY_AGAIN_MS = 30_000;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The server never answered, or answered that it is overloaded. A real answer ("not found", "invalid") is not a drop. */
export function isDropped(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const response: unknown = 'response' in e ? e.response : undefined;
  if (typeof response === 'object' && response !== null) {
    const status: unknown = 'status' in response ? response.status : undefined;
    return typeof status === 'number' && (status === 429 || status >= 500);
  }
  return 'isAxiosError' in e || e.message === 'fetch failed';
}

/** What went wrong, for the server log: name, message and network code only, never the request or its signatures. */
export function describeError(e: unknown): string {
  if (!(e instanceof Error)) {
    // The Stellar SDK throws the RPC's own errors as plain {code, message} objects.
    const isRpcError = typeof e === 'object' && e !== null && 'code' in e && 'message' in e;
    return isRpcError ? `RPC error ${String(e.code)}: ${String(e.message)}` : 'unknown error';
  }
  const cause: unknown = e.cause;
  const source = typeof cause === 'object' && cause !== null && 'code' in cause ? cause : e;
  const code: unknown = 'code' in source ? source.code : undefined;
  return `${e.name}: ${e.message}${typeof code === 'string' ? ` (${code})` : ''}`;
}

/**
 * `taken`: it can never land, because another transaction has its account number. Signing a new one is safe.
 * `unknown`: no final answer in time. It may still land, so never report it as failed or send a new one.
 */
export type SubmitStatus = 'success' | 'failed' | 'rejected' | 'taken' | 'unknown';

type ChainReads = Pick<rpc.Server, 'getTransaction' | 'getLedgerEntries'>;

export const hashOf = (tx: Transaction): string => Buffer.from(tx.hash()).toString('hex');

/** A ledger by which the account number `tx` needs was used, by `tx` or by another transaction. */
async function numberUsedBy(
  server: Pick<ChainReads, 'getLedgerEntries'>,
  tx: Transaction,
): Promise<number | undefined> {
  const accountId = Keypair.fromPublicKey(tx.source).xdrAccountId();
  const { entries, latestLedger } = await server.getLedgerEntries(
    xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId })),
  );
  const data = entries[0]?.val;
  return data?.type === 'account' && data.account.seqNum >= BigInt(tx.sequence)
    ? latestLedger
    : undefined;
}

/** Waits until the chain says what became of a sent transaction, through dropped calls on the way. */
export async function waitForFinal(
  server: ChainReads,
  tx: Transaction,
  delayMs = 1_000,
): Promise<SubmitStatus> {
  const hash = hashOf(tx);
  let missing = 0;
  for (let poll = 0; poll < POLLS; poll++) {
    try {
      const [found, usedBy] = await Promise.all([
        server.getTransaction(hash),
        numberUsedBy(server, tx).catch(() => undefined),
      ]);
      if (found.status === rpc.Api.GetTransactionStatus.SUCCESS) return 'success';
      if (found.status === rpc.Api.GetTransactionStatus.FAILED) return 'failed';
      // Its number is used up, and it isn't in the ledgers up to there: another transaction used it. RPC servers can
      // be a ledger apart, so an answer from one that is behind doesn't count, and it takes two in a row.
      missing = usedBy !== undefined && found.latestLedger >= usedBy ? missing + 1 : 0;
      if (missing === 2) return 'taken';
    } catch (e) {
      if (!isDropped(e)) throw e;
    }
    await pause(delayMs);
  }
  return 'unknown';
}

/** Sends one signed transaction and waits until it is final. */
export async function submitAndWait(
  server: ChainReads & Pick<rpc.Server, 'sendTransaction'>,
  tx: Transaction,
  delayMs = 1_000,
): Promise<{ hash: string; status: SubmitStatus }> {
  const hash = hashOf(tx);
  for (let attempt = 1; attempt <= SENDS; attempt++) {
    try {
      const { status, errorResult } = await server.sendTransaction(tx);
      // After a drop, a refusal can mean "the first copy already landed", so only the chain can say.
      if (attempt === 1 && isTaken(status, errorResult?.result.type))
        return { hash, status: 'taken' };
      if (attempt === 1 && status === 'ERROR') return { hash, status: 'rejected' };
      break;
    } catch (e) {
      if (!isDropped(e)) throw e;
      await pause(delayMs / 2);
    }
  }
  return { hash, status: await waitForFinal(server, tx, delayMs) };
}

/** The network refused a send over the account's number: another transaction from it is waiting, or has landed. */
export function isTaken(sendStatus: unknown, resultCode: unknown): boolean {
  return sendStatus === 'TRY_AGAIN_LATER' || resultCode === 'txBadSeq';
}

/** Runs `attempt` again while its transaction is `taken`. Each attempt must read the account's number and sign anew. */
export async function retryWhenTaken<T extends { status: SubmitStatus }>(
  attempt: () => Promise<T>,
  { delayMs = 1_000, forMs = TRY_AGAIN_MS } = {},
): Promise<T> {
  const until = Date.now() + forMs;
  for (;;) {
    const result = await attempt();
    if (result.status !== 'taken' || Date.now() >= until) return result;
    console.warn('[chain] another server used this account first; trying again');
    // Random, or the servers that clashed would clash again.
    await pause(delayMs * (1 + 2 * Math.random()));
  }
}
