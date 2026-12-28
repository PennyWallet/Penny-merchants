/** A classic account as the RPC's `getLedgerEntries` returns it, for tests. */
import { Keypair, xdr, type rpc } from '@stellar/stellar-sdk';

/** The account's entry with `seqNum` as its last used number, read when `latestLedger` was the newest ledger. */
export function accountAt(
  address: string,
  seqNum: bigint,
  latestLedger: number,
): rpc.Api.GetLedgerEntriesResponse {
  const accountId = Keypair.fromPublicKey(address).xdrAccountId();
  const account = new xdr.AccountEntry({
    accountId,
    balance: 10_000_000_000n,
    seqNum,
    numSubEntries: 0,
    inflationDest: null,
    flags: 0,
    homeDomain: '',
    thresholds: new Uint8Array([1, 0, 0, 0]),
    signers: [],
    ext: xdr.AccountEntryExt.v0(),
  });
  return {
    latestLedger,
    entries: [
      {
        key: xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId })),
        val: xdr.LedgerEntryData.account(account),
      },
    ],
  };
}
