/**
 * Our own x402 facilitator, run in-process (Decision.md D23). It is the OFFICIAL `x402Facilitator` with the
 * official `@x402/stellar` exact scheme, configured, never re-implemented:
 * - our friendbot-funded fee key (`FACILITATOR_SECRET`);
 * - a fee ceiling from config (a policy-guarded smart-account payment simulates at 3.79M stroops the
 *   first time, above the library's 50,000 default; spike V1);
 * - ONE tolerance: simulation events that are `spending_limit_enforced` from OUR configured spending-limit
 *   policy are dropped before the library's own event check. Every other check (exactly one transfer, its
 *   asset, payer, recipient and amount) still runs unchanged, and any other extra event still fails.
 *
 * The tolerance wraps a method the typings mark private, pinned to @x402/stellar 2.34.x. If the method
 * disappears, building the facilitator throws (and a unit test fails) instead of silently skipping the filter.
 *
 * Several servers can run this at once with the same fee key; settle.ts keeps their payments from being lost (D49).
 *
 * Roadmap: R4.12, R2.13, R9.91 · Req: M1, M3 · Design: ARCHITECTURE.md §8.5, Decision.md D23
 */
import { x402Facilitator } from '@x402/core/facilitator';
import type { FacilitatorClient } from '@x402/core/server';
import type { Network, SupportedResponse } from '@x402/core/types';
import { createEd25519Signer } from '@x402/stellar';
import { ExactStellarScheme } from '@x402/stellar/exact/facilitator';
import { Address, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { RPC_TIMEOUT_MS } from './chain-calls.js';
import type { ServerEnv } from './env.js';
import { createSettling } from './settle.js';

export const POLICY_EVENT = 'spending_limit_enforced';
const PATCHED_METHOD = 'validateSimulationEvents';

/** True only for a `spending_limit_enforced` contract event emitted by `policyId`. */
export function isPolicyEvent(diagnostic: xdr.DiagnosticEvent, policyId: string): boolean {
  const event = diagnostic.event;
  if (event.type.name !== 'contract' || event.contractId === null) return false;
  const topic = event.body.v0.topics[0];
  if (topic === undefined) return false;
  let name: unknown;
  try {
    name = scValToNative(topic);
  } catch {
    return false;
  }
  if (name !== POLICY_EVENT) return false;
  return (
    Address.fromScAddress(xdr.ScAddress.scAddressTypeContract(event.contractId)).toString() ===
    policyId
  );
}

type EventCheck = (events: xdr.DiagnosticEvent[], ...rest: unknown[]) => unknown;

function hasEventCheck(target: object): target is Record<typeof PATCHED_METHOD, EventCheck> {
  return typeof (target as Record<string, unknown>)[PATCHED_METHOD] === 'function';
}

/**
 * Drops our policy's events, then runs the library's own check on the rest. Throws if the library no
 * longer has the method, so an upgrade can't quietly turn the tolerance into a no-op or a bypass.
 */
export function tolerateSpendingLimitEvents(scheme: ExactStellarScheme, policyId: string): void {
  const target: object = scheme;
  if (!hasEventCheck(target)) {
    throw new Error(
      `@x402/stellar no longer has ${PATCHED_METHOD}; re-check Decision.md D23 before upgrading`,
    );
  }
  const stock = target[PATCHED_METHOD].bind(scheme);
  const filtered: EventCheck = (events, ...rest) =>
    stock(
      events.filter((e) => !isPolicyEvent(e, policyId)),
      ...rest,
    );
  target[PATCHED_METHOD] = filtered;
}

function isNetwork(value: string): value is Network {
  return /^[^:]+:.+$/.test(value);
}

/** The facilitator types `network` as a plain string; the client type wants `namespace:reference`. */
function supported(raw: ReturnType<x402Facilitator['getSupported']>): SupportedResponse {
  const kinds: SupportedResponse['kinds'] = [];
  for (const kind of raw.kinds) {
    const { network } = kind;
    if (isNetwork(network)) kinds.push({ ...kind, network });
  }
  return { ...raw, kinds };
}

export interface Facilitator {
  client: FacilitatorClient;
  scheme: ExactStellarScheme;
}

export function createFacilitator(env: ServerEnv): Facilitator {
  const { config } = env;
  const settling = createSettling(
    createEd25519Signer(env.facilitatorSecret, config.network),
    new rpc.Server(config.rpcUrl, { timeout: RPC_TIMEOUT_MS }),
  );
  const scheme = new ExactStellarScheme([settling.signer], {
    rpcConfig: { url: config.rpcUrl, horizonUrl: config.horizonUrl },
    maxTransactionFeeStroops: env.facilitatorMaxFeeStroops,
  });
  tolerateSpendingLimitEvents(scheme, config.spendingLimitPolicy);
  settling.attach(scheme);
  const facilitator = new x402Facilitator().register(config.network, scheme);
  // One settle at a time: they share the fee account's sequence number. Other servers share it too: see settle.ts.
  let queue: Promise<unknown> = Promise.resolve();
  const client: FacilitatorClient = {
    verify: (payload, requirements) => facilitator.verify(payload, requirements),
    settle: (payload, requirements) => {
      const run = queue.then(() =>
        settling.settle(() => facilitator.settle(payload, requirements)),
      );
      queue = run.catch(() => undefined);
      return run;
    },
    getSupported: () => Promise.resolve(supported(facilitator.getSupported())),
  };
  return { client, scheme };
}
