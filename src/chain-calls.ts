/**
 * Sends one transaction and waits for it, through dropped connections (Decision.md D42). Dropped reads are
 * already repeated underneath (rpc-fetch.ts); a send is repeated only here, where the chain is checked after.
 * Nothing here signs: a transaction is signed once by the caller, and only that exact transaction is resent.
 * The network accepts one transaction hash once, so sending it again can't pay twice.
 *
 * Roadmap: R9.49 · Design: ARCHITECTURE.md §8.4, §8.5
 */
import { rpc, type FeeBumpTransaction, type Transaction } from '@stellar/stellar-sdk';

/** For a send with no answer; without it a dead connection can hang for a minute. */
export const RPC_TIMEOUT_MS = 30_000;
const SENDS = 3;
const POLLS = 30;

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
  if (!(e instanceof Error)) return 'unknown error';
  const cause: unknown = e.cause;
  const source = typeof cause === 'object' && cause !== null && 'code' in cause ? cause : e;
  const code: unknown = 'code' in source ? source.code : undefined;
  return `${e.name}: ${e.message}${typeof code === 'string' ? ` (${code})` : ''}`;
}

/** `unknown`: no final answer in time. It may still land, so never report it as failed. */
export type SubmitStatus = 'success' | 'failed' | 'rejected' | 'busy' | 'unknown';

/** Sends one signed transaction and waits until it is final, through dropped calls on the way. */
export async function submitAndWait(
  server: Pick<rpc.Server, 'sendTransaction' | 'getTransaction'>,
  tx: Transaction | FeeBumpTransaction,
  delayMs = 1_000,
): Promise<{ hash: string; status: SubmitStatus }> {
  const hash = Buffer.from(tx.hash()).toString('hex');
  for (let attempt = 1; attempt <= SENDS; attempt++) {
    try {
      const sent = await server.sendTransaction(tx);
      // After a drop, an error can mean "the first copy already landed", so only the chain can say.
      if (attempt === 1 && sent.status === 'ERROR') return { hash, status: 'rejected' };
      if (attempt === 1 && sent.status === 'TRY_AGAIN_LATER') return { hash, status: 'busy' };
      break;
    } catch (e) {
      if (!isDropped(e)) throw e;
      await pause(delayMs / 2);
    }
  }
  for (let poll = 0; poll < POLLS; poll++) {
    try {
      const { status } = await server.getTransaction(hash);
      if (status === rpc.Api.GetTransactionStatus.SUCCESS) return { hash, status: 'success' };
      if (status === rpc.Api.GetTransactionStatus.FAILED) return { hash, status: 'failed' };
    } catch (e) {
      if (!isDropped(e)) throw e;
    }
    await pause(delayMs);
  }
  return { hash, status: 'unknown' };
}
