/**
 * The facilitator's one tolerance, tested on the simulation events of a REAL settled smart-account payment
 * (test/fixtures/x402-settle-simulation.json, recorded by scripts/spike/05-facilitator.ts):
 * our policy's event passes, the stock check alone refuses it, and any other extra event still fails.
 *
 * Roadmap: R4.12 · Design: Decision.md D23
 */
import { createEd25519Signer } from '@x402/stellar';
import { ExactStellarScheme } from '@x402/stellar/exact/facilitator';
import { Keypair, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import recording from '../test/fixtures/x402-settle-simulation.json' with { type: 'json' };
import { parseServerEnv } from './env.js';
import { createFacilitator, isPolicyEvent, tolerateSpendingLimitEvents } from './facilitator.js';
import { VALID } from '../test/test-env.js';

const POLICY = recording.spendingLimitPolicy;
const OTHER_CONTRACT = recording.asset; // any contract that is not our policy

function events(): xdr.DiagnosticEvent[] {
  return recording.events.map((b64) => xdr.DiagnosticEvent.fromXDR(b64, 'base64'));
}

type Check = (
  events: xdr.DiagnosticEvent[],
  from: string,
  to: string,
  amount: bigint,
  asset: string,
) => { invalidReason?: string } | undefined;

/** Calls the scheme's (private) event check the way `verify` does, with the recorded payment's values. */
function check(scheme: ExactStellarScheme, evs: xdr.DiagnosticEvent[]): string | undefined {
  const target = scheme as unknown as { validateSimulationEvents: Check };
  const res = target.validateSimulationEvents(
    evs,
    recording.payer,
    recording.payTo,
    BigInt(recording.amount),
    recording.asset,
  );
  return res === undefined ? undefined : (res.invalidReason ?? 'invalid');
}

function scheme(): ExactStellarScheme {
  return new ExactStellarScheme([
    createEd25519Signer(Keypair.random().secret(), 'stellar:testnet'),
  ]);
}

describe('facilitator policy-event tolerance', () => {
  it('finds exactly one event from our policy in the recorded simulation', () => {
    expect(events().filter((e) => isPolicyEvent(e, POLICY))).toHaveLength(1);
    expect(events().filter((e) => isPolicyEvent(e, OTHER_CONTRACT))).toHaveLength(0);
  });

  it('the stock check refuses the real payment (why the tolerance exists)', () => {
    expect(check(scheme(), events())).toBe('invalid_exact_stellar_payload_event_not_transfer');
  });

  it('with the tolerance, the real payment passes every stock check', () => {
    const s = scheme();
    tolerateSpendingLimitEvents(s, POLICY);
    expect(check(s, events())).toBeUndefined();
  });

  it('the same event from any other contract still fails', () => {
    const s = scheme();
    tolerateSpendingLimitEvents(s, OTHER_CONTRACT);
    expect(check(s, events())).toBe('invalid_exact_stellar_payload_event_not_transfer');
  });

  it('a second transfer still fails after our policy event is dropped', () => {
    const s = scheme();
    tolerateSpendingLimitEvents(s, POLICY);
    const evs = events();
    const transfer = evs.find((e) => e.event.type.name === 'contract' && !isPolicyEvent(e, POLICY));
    expect(transfer).toBeDefined();
    if (transfer === undefined) return;
    expect(check(s, [...evs, transfer])).toBe('invalid_exact_stellar_payload_multiple_transfers');
  });

  it('a wrong amount or recipient is still caught', () => {
    const s = scheme();
    tolerateSpendingLimitEvents(s, POLICY);
    const target = s as unknown as { validateSimulationEvents: Check };
    const evs = events();
    const amount = BigInt(recording.amount);
    expect(
      target.validateSimulationEvents(
        evs,
        recording.payer,
        recording.payTo,
        amount + 1n,
        recording.asset,
      )?.invalidReason,
    ).toBe('invalid_exact_stellar_payload_event_wrong_amount');
    expect(
      target.validateSimulationEvents(
        evs,
        recording.payer,
        Keypair.random().publicKey(),
        amount,
        recording.asset,
      )?.invalidReason,
    ).toBe('invalid_exact_stellar_payload_event_wrong_to');
  });

  it('refuses to build if the library loses the method it wraps', () => {
    // Guards the pin to @x402/stellar 2.34.x: a rename must fail loudly, not skip the filter.
    expect(
      typeof (scheme() as unknown as Record<string, unknown>)['validateSimulationEvents'],
    ).toBe('function');
    const renamed = Object.create(null) as ExactStellarScheme;
    expect(() => tolerateSpendingLimitEvents(renamed, POLICY)).toThrow(/validateSimulationEvents/);
  });

  it('builds from the server env and advertises stellar:testnet with our fee ceiling', async () => {
    const env = parseServerEnv(VALID);
    const { client, scheme: s } = createFacilitator(env);
    expect(s.maxTransactionFeeStroops).toBe(env.facilitatorMaxFeeStroops);
    expect(s.rpcConfig).toEqual({ url: env.config.rpcUrl, horizonUrl: env.config.horizonUrl });
    const supported = await client.getSupported();
    expect(supported.kinds.map((k) => k.network)).toContain('stellar:testnet');
  });
});
