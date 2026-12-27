/**
 * Which storage is renewed when the fee sponsor adds a device (R9.78, D48).
 */
import { Address, Keypair, nativeToScVal, StrKey, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { VALID } from '../test/test-env.js';
import { parseServerEnv } from './env.js';
import { storageToPrepay } from './prepaid-storage.js';

const { config } = parseServerEnv(VALID);
const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n) as never);
const [WALLET, SELLERS, OTHER] = [contract(1), contract(2), contract(3)] as [
  string,
  string,
  string,
];

const call = (policies: string[] | xdr.ScVal, name = 'add_context_rule') =>
  xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: new Address(WALLET).toScAddress(),
      functionName: name,
      args: [
        ...[1, 2, 3, 4].map(() => xdr.ScVal.scvVoid()),
        Array.isArray(policies)
          ? xdr.ScVal.scvMap(
              policies.map(
                (p) =>
                  new xdr.ScMapEntry({ key: new Address(p).toScVal(), val: xdr.ScVal.scvVoid() }),
              ),
            )
          : policies,
      ],
    }),
  );

const entry = (
  owner: string,
  key: xdr.ScVal,
  durability: xdr.ContractDataDurability = xdr.ContractDataDurability.persistent,
) =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({ contract: new Address(owner).toScAddress(), key, durability }),
  );
const named = (...parts: unknown[]) =>
  xdr.ScVal.scvVec(
    parts.map((p) =>
      typeof p === 'string' ? xdr.ScVal.scvSymbol(p) : nativeToScVal(p, { type: 'u32' }),
    ),
  );
const instance = xdr.ScVal.scvLedgerKeyContractInstance();

const own = {
  wallet: entry(WALLET, instance),
  rule: entry(WALLET, named('ContextRuleData', 4)),
  signer: entry(WALLET, named('SignerData', 4)),
  list: entry(SELLERS, named('Config', 4)),
};
/** What such a call really touches, by kind (testnet, 2026-12-27). */
const touched = [
  own.wallet,
  own.rule,
  own.signer,
  own.list,
  entry(SELLERS, instance), // everyone's
  entry(OTHER, instance), // the passkey verifier
  entry(OTHER, named('Config', 4)), // not a limit of this device
  entry(WALLET, named('Nonce'), xdr.ContractDataDurability.temporary),
  xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: new Uint8Array(32) })),
  xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.random().xdrAccountId() })),
];
const ids = (keys: xdr.LedgerKey[]) => keys.map((k) => k.toXDR('base64'));

describe('storageToPrepay', () => {
  it("renews the wallet, the new device's rule and list, and the USDC balance; nothing shared", () => {
    const keys = storageToPrepay(call([SELLERS]), touched, config);
    expect(ids(keys).slice(0, 4)).toEqual(ids(Object.values(own)));
    expect(keys).toHaveLength(5);
    const balance = keys[4];
    if (balance?.type !== 'contractData') throw new Error('no balance entry');
    expect(Address.fromScAddress(balance.contractData.contract).toString()).toBe(config.usdcSac);
    expect(balance.contractData.key.toXDR('base64')).toBe(
      xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Balance'), new Address(WALLET).toScVal()]).toXDR(
        'base64',
      ),
    );
  });

  it("does nothing for a device with OpenZeppelin's limit, which standard shops refuse anyway", () => {
    for (const policies of [
      [config.spendingLimitPolicy],
      [SELLERS, config.spendingLimitPolicy],
      [],
    ])
      expect(storageToPrepay(call(policies), touched, config)).toEqual([]);
  });

  it('does nothing for any other call, or one it cannot read', () => {
    const odd = [
      call([SELLERS], 'remove_context_rule'),
      call(xdr.ScVal.scvVoid()),
      call(
        xdr.ScVal.scvMap([
          new xdr.ScMapEntry({ key: xdr.ScVal.scvU32(1), val: xdr.ScVal.scvVoid() }),
        ]),
      ),
      xdr.HostFunction.hostFunctionTypeUploadContractWasm(new Uint8Array(1)),
    ];
    for (const func of odd) expect(storageToPrepay(func, touched, config)).toEqual([]);
    // Nothing of the wallet's among what the transaction touched: don't guess.
    expect(storageToPrepay(call([SELLERS]), [], config)).toEqual([]);
  });
});
