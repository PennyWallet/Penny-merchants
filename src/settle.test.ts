/**
 * Two shop servers settling at once with one fee account (Decision.md D49). The official library runs here; only
 * its payment check is skipped, and the network's answers are played back.
 *
 * Roadmap: R9.91
 */
import type { PaymentPayload, PaymentRequirements, SettleResponse } from '@x402/core/types';
import { createEd25519Signer } from '@x402/stellar';
import { ExactStellarScheme } from '@x402/stellar/exact/facilitator';
import {
  Account,
  Contract,
  Keypair,
  Networks,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  type rpc,
} from '@stellar/stellar-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountAt } from '../test/ledger-account.js';
import { createSettling } from './settle.js';

const RPC = 'https://rpc.example';
const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const fee = Keypair.random();
const payer = 'CD6V3XROGIJSNCVNI2HHZK5MCEM26PV2YUZLP7GVI5TXYJUGUGG46DOP';
const requirements: PaymentRequirements = {
  scheme: 'exact',
  network: 'stellar:testnet',
  asset: USDC,
  amount: '500000',
  payTo: Keypair.random().publicKey(),
  maxTimeoutSeconds: 300,
  extra: { areFeesSponsored: true },
};
const payment = new TransactionBuilder(new Account(Keypair.random().publicKey(), '0'), {
  fee: '100',
  networkPassphrase: Networks.TESTNET,
})
  .addOperation(new Contract(USDC).call('transfer'))
  .setTimeout(60)
  .build();
const payload: PaymentPayload = {
  x402Version: 2,
  accepted: requirements,
  payload: { transaction: payment.toXdr() },
};

/** What the network answers to each send, in order. `lost`: no answer at all. */
type Send = 'PENDING' | 'TRY_AGAIN_LATER' | 'ERROR' | 'lost';
/** What became of each sent transaction, in order. */
type Fate = 'lands' | 'fails' | 'overtaken' | 'unheard';

/** The fee account's number starts at 10. Every send uses the next one, whoever wins it. */
function network(sends: Send[], fates: Fate[]) {
  let used = 10n;
  const sent: Transaction[] = [];
  /** Whether the payment passes the library's checks. */
  const checks = vi.fn(() => true);
  vi.stubGlobal('fetch', async (...[input, init]: Parameters<typeof fetch>) => {
    const call = (await new Request(input, init).json()) as {
      id: number;
      method: string;
      params: { transaction?: string };
    };
    const answer = (result: object) => Response.json({ jsonrpc: '2.0', id: call.id, result });
    if (call.method === 'getLedgerEntries') {
      const { entries, latestLedger } = accountAt(fee.publicKey(), used, 500);
      const [e] = entries;
      return answer({
        latestLedger,
        entries: [{ key: e?.key.toXdr('base64'), xdr: e?.val.toXdr('base64') }],
      });
    }
    const status = sends[sent.length] ?? 'PENDING';
    sent.push(new Transaction(call.params.transaction ?? '', Networks.TESTNET));
    if (status === 'lost') throw new TypeError('fetch failed');
    return answer({ status, hash: hash(sent.at(-1)), latestLedger: 500 });
  });
  const chain = {
    getTransaction: (wanted: string) => {
      const i = sent.findIndex((tx) => hash(tx) === wanted);
      const fate = fates[i];
      if (fate === 'unheard') return Promise.resolve({ status: 'NOT_FOUND', latestLedger: 501 });
      used = BigInt(sent[i]?.sequence ?? 0);
      const status = { lands: 'SUCCESS', fails: 'FAILED', overtaken: 'NOT_FOUND' }[fate ?? 'lands'];
      return Promise.resolve({ status, latestLedger: 501 });
    },
    getLedgerEntries: () => Promise.resolve(accountAt(fee.publicKey(), used, 501)),
  } as unknown as Pick<rpc.Server, 'getTransaction' | 'getLedgerEntries'>;
  return { sent, chain, checks };
}
const hash = (tx: Transaction | undefined) => Buffer.from(tx?.hash() ?? '').toString('hex');

async function settle(
  { chain, checks }: ReturnType<typeof network>,
  { forMs = 5_000, signer = createEd25519Signer(fee.secret()) } = {},
): Promise<SettleResponse> {
  const settling = createSettling(signer, chain, { delayMs: 0, forMs });
  const scheme = new ExactStellarScheme([settling.signer], { rpcConfig: { url: RPC } });
  settling.attach(scheme);
  Object.assign(scheme, {
    _verify: () =>
      Promise.resolve(
        checks()
          ? {
              response: { isValid: true, payer },
              simResponse: { transactionData: new SorobanDataBuilder() },
            }
          : { response: { isValid: false, invalidReason: 'invalid_amount', payer } },
      ),
  });
  return settling.settle(() => scheme.settle(payload, requirements));
}

beforeEach(() => {
  for (const method of ['warn', 'error'] as const)
    vi.spyOn(console, method).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('settling with a fee account other servers use too', () => {
  it('settles once when nothing gets in the way', async () => {
    const net = network(['PENDING'], ['lands']);
    const paid = await settle(net);
    expect(paid).toMatchObject({ success: true, transaction: hash(net.sent[0]), payer });
    expect(net.sent).toHaveLength(1);
  });

  it('settles again with a new number when another server used it, and checks the payment again', async () => {
    const net = network(['PENDING', 'TRY_AGAIN_LATER', 'PENDING'], ['overtaken', 'lands', 'lands']);
    const paid = await settle(net);
    expect(paid).toMatchObject({ success: true, transaction: hash(net.sent[2]) });
    expect(net.sent.map((tx) => tx.sequence)).toEqual(['11', '12', '12']);
    expect(net.checks).toHaveBeenCalledTimes(3);
    // Always the buyer's one signed transfer, never a changed one.
    for (const tx of net.sent) expect(tx.operations).toEqual(payment.operations);
  });

  it('never settles again while the payment may still land, and names the transaction', async () => {
    const net = network(['PENDING'], ['unheard']);
    expect(await settle(net)).toMatchObject({ success: false, transaction: hash(net.sent[0]) });
    expect(net.sent).toHaveLength(1);
  });

  it('never settles again after the payment failed on the chain', async () => {
    const net = network(['PENDING'], ['fails']);
    expect(await settle(net)).toMatchObject({ success: false, transaction: hash(net.sent[0]) });
    expect(net.sent).toHaveLength(1);
  });

  it('says paid when the send got no answer but the payment landed', async () => {
    const net = network(['lost'], ['lands']);
    expect(await settle(net)).toEqual({
      success: true,
      network: 'stellar:testnet',
      transaction: hash(net.sent[0]),
      payer,
    });
    expect(net.sent).toHaveLength(1);
  });

  it('never settles again after the network refused it for another reason', async () => {
    const net = network(['ERROR'], ['overtaken']);
    expect(await settle(net)).toMatchObject({ success: false, transaction: '' });
    expect(net.sent).toHaveLength(1);
  });

  it('stops when the payment no longer passes its checks the second time', async () => {
    const net = network(['PENDING'], ['overtaken']);
    net.checks.mockReturnValueOnce(true).mockReturnValueOnce(false);
    expect(await settle(net)).toMatchObject({ success: false, errorReason: 'invalid_amount' });
    expect(net.checks).toHaveBeenCalledTimes(2);
    expect(net.sent).toHaveLength(1);
  });

  it('sends nothing for a payment that fails its checks', async () => {
    const net = network([], []);
    net.checks.mockReturnValue(false);
    const refused = await settle(net);
    expect(refused).toMatchObject({
      success: false,
      errorReason: 'invalid_amount',
      transaction: '',
    });
    expect(net.checks).toHaveBeenCalledTimes(1);
    expect(net.sent).toHaveLength(0);
  });

  it('does not wait for a transaction that could not be signed', async () => {
    const net = network([], []);
    const getTransaction = vi.spyOn(net.chain, 'getTransaction');
    const signTransaction = () =>
      Promise.resolve({ signedTxXdr: '', error: { message: 'no', code: -1 } });
    const signer = { ...createEd25519Signer(fee.secret()), signTransaction };
    expect(await settle(net, { signer })).toMatchObject({ success: false, transaction: '' });
    expect(getTransaction).not.toHaveBeenCalled();
  });

  it('gives up when its time is over, and says that nothing was sent', async () => {
    const net = network(['PENDING'], ['overtaken']);
    expect(await settle(net, { forMs: 0 })).toMatchObject({ success: false, transaction: '' });
    expect(net.sent).toHaveLength(1);
  });

  it('refuses to start if the library loses the method it replaces', () => {
    const settling = createSettling(createEd25519Signer(fee.secret()), network([], []).chain);
    expect(() => settling.attach(Object.create(null) as ExactStellarScheme)).toThrow(
      /pollForTransaction/,
    );
  });
});
