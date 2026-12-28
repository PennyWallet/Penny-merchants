/**
 * Runs the official facilitator's `settle` until the chain has decided (Decision.md D49).
 *
 * Every shop server pays network fees from one account, so two of them settling at the same moment can use the same
 * account number, and only one of the two transactions can land. For the other one the library waits up to 5 minutes,
 * longer than the live site lets a request run, or answers that the payment failed. Here instead:
 * - the chain says what became of the transaction the library signed, not the library's error text;
 * - one that can never land is settled again, from the start, checks included. That can't charge twice: the chain
 *   accepts the buyer's signature once;
 * - while it may still land, nothing is repeated and the answer carries its hash.
 *
 * It replaces a method the typings mark private, pinned to @x402/stellar 2.34.x, and throws if that method is gone,
 * like the event tolerance in facilitator.ts.
 *
 * Roadmap: R9.91 · Req: M1 · Design: ARCHITECTURE.md §8.5, Decision.md D49
 */
import { TESTNET_PASSPHRASE } from '@penny/core';
import type { SettleResponse } from '@x402/core/types';
import type { FacilitatorStellarSigner } from '@x402/stellar';
import type { ExactStellarScheme } from '@x402/stellar/exact/facilitator';
import { Transaction } from '@stellar/stellar-sdk';
import { hashOf, isTaken, retryWhenTaken, waitForFinal, type SubmitStatus } from './chain-calls.js';

const PATCHED_METHOD = 'pollForTransaction';
type Poll = () => Promise<{ success: boolean }>;

function hasPoll(target: object): target is Record<typeof PATCHED_METHOD, Poll> {
  return typeof (target as Record<string, unknown>)[PATCHED_METHOD] === 'function';
}

/** The network's answer to the send, when it refused it. The library passes it on in `extra`. */
function refusal({ extra }: SettleResponse): SubmitStatus | undefined {
  if (isTaken(extra?.['rpcStatus'], extra?.['errorResultCode'])) return 'taken';
  return extra?.['rpcStatus'] === 'ERROR' ? 'rejected' : undefined;
}

export interface Settling {
  /** The fee account's signer. The scheme must be built with this one. */
  signer: FacilitatorStellarSigner;
  /** Makes the scheme wait for a sent transaction our way. */
  attach(scheme: ExactStellarScheme): void;
  /** Runs one settlement. Never two at once: they would share the "last signed" transaction. */
  settle(run: () => Promise<SettleResponse>): Promise<SettleResponse>;
}

export function createSettling(
  feeSigner: FacilitatorStellarSigner,
  server: Parameters<typeof waitForFinal>[0],
  timing: { delayMs?: number; forMs?: number } = {},
): Settling {
  let sent: { tx: Transaction; status?: SubmitStatus } | undefined;
  const lastSent = () => sent;
  const follow = (tx: Transaction): Promise<SubmitStatus> =>
    waitForFinal(server, tx, timing.delayMs).catch(() => 'unknown');

  async function once(run: () => Promise<SettleResponse>) {
    sent = undefined;
    const response = await run();
    const last = lastSent();
    // Nothing signed, so nothing sent: the payment failed the library's checks, or an account read failed.
    if (response.success || last === undefined)
      return { status: response.success ? 'success' : 'rejected', response } as const;
    const status = refusal(response) ?? last.status ?? (await follow(last.tx));
    const { network, payer } = response;
    const transaction = status === 'taken' || status === 'rejected' ? '' : hashOf(last.tx);
    if (status !== 'success') return { status, response: { ...response, transaction } };
    // The library got no answer to its send, but the payment landed.
    const paid = { success: true, network, transaction, ...(payer === undefined ? {} : { payer }) };
    return { status, response: paid };
  }

  return {
    signer: {
      ...feeSigner,
      signTransaction: async (txXdr, options) => {
        const signed = await feeSigner.signTransaction(txXdr, options);
        if (signed.error === undefined) sent = { tx: new Transaction(txXdr, TESTNET_PASSPHRASE) };
        return signed;
      },
    },
    attach(scheme) {
      const target: object = scheme;
      if (!hasPoll(target)) {
        throw new Error(
          `@x402/stellar no longer has ${PATCHED_METHOD}; re-check Decision.md D49 before upgrading`,
        );
      }
      target[PATCHED_METHOD] = async () => {
        const last = lastSent();
        if (last === undefined) return { success: false };
        last.status = await follow(last.tx);
        return { success: last.status === 'success' };
      };
    },
    settle: async (run) => (await retryWhenTaken(() => once(run), timing)).response,
  };
}
