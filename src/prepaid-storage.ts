/**
 * Storage rent, paid ahead for a device that may pay only approved sellers (Decision.md D48).
 *
 * A smart account renews its storage inside the payment that reads it. A new device's storage lasts 7 days and its
 * first payment renews it to 30, so that one declares about 390,000 stroops instead of 23,000. After that, each day
 * without a payment adds some 25,000 (testnet, 2026-12-28). The shop's facilitator pays, and by default the x402 one
 * refuses anything over 50,000. Such a device is the kind that pays those shops, so they would turn away its first
 * payment. Renewed far ahead when the device is added, its payments carry no rent for about two months.
 *
 * Roadmap: R9.78 · Req: L8 · Design: ARCHITECTURE.md §8.5
 */
import type { PennyConfig } from '@penny/core';
import { Address, xdr } from '@stellar/stellar-sdk';

/** 90 days. The account renews an entry once it has less than 29 left. */
export const PREPAID_LEDGERS = 90 * 17_280;
/** `add_context_rule(context_type, name, valid_until, signers, policies)`, in stellar-accounts v0.8.0. */
const POLICIES_ARG = 4;

const addressOf = (a: xdr.ScAddress): string => Address.fromScAddress(a).toString();

/** The limits on the device a call adds, by contract address. Undefined when it doesn't add one. */
function limitsAdded(func: xdr.HostFunction): { wallet: string; policies: string[] } | undefined {
  if (func.type !== 'hostFunctionTypeInvokeContract') return undefined;
  const { contractAddress, functionName, args } = func.invokeContract;
  if (functionName.toString() !== 'add_context_rule') return undefined;
  const map = args[POLICIES_ARG];
  if (map?.type !== 'scvMap') return undefined;
  const keys = (map.map ?? []).map((e) => e.key);
  if (keys.some((k) => k.type !== 'scvAddress')) return undefined;
  return {
    wallet: addressOf(contractAddress),
    policies: keys.map((k) => Address.fromScVal(k).toString()),
  };
}

/** The wallet's own USDC balance, which each payment also renews. */
const balanceKey = (wallet: string, usdc: string): xdr.LedgerKey =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(usdc).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Balance'), new Address(wallet).toScVal()]),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );

/**
 * What to renew after a sponsored call, given the entries it touched: the wallet itself, the new device's rule and
 * the settings of its limits. Nothing unless the call added a device without OpenZeppelin's spending limit, because
 * standard facilitators refuse that one whatever it costs. Contracts everyone shares are never renewed here.
 */
export function storageToPrepay(
  func: xdr.HostFunction,
  touched: readonly xdr.LedgerKey[],
  config: Pick<PennyConfig, 'spendingLimitPolicy' | 'usdcSac'>,
): xdr.LedgerKey[] {
  const added = limitsAdded(func);
  if (added === undefined || added.policies.length === 0) return [];
  if (added.policies.includes(config.spendingLimitPolicy)) return [];
  const own = touched.filter((k) => {
    if (k.type !== 'contractData' || k.contractData.durability.name !== 'persistent') return false;
    const owner = addressOf(k.contractData.contract);
    const isContract = k.contractData.key.type === 'scvLedgerKeyContractInstance';
    return owner === added.wallet || (added.policies.includes(owner) && !isContract);
  });
  return own.length === 0 ? [] : [...own, balanceKey(added.wallet, config.usdcSac)];
}
