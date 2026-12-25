import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  rpc,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { describeError, isDropped, submitAndWait } from './chain-calls.js';

const drop = () => Object.assign(new Error('fetch failed'), { isAxiosError: true });
const answered = (status: number) =>
  Object.assign(new Error('bad status'), { isAxiosError: true, response: { status } });

const key = Keypair.random();
const tx = new TransactionBuilder(new Account(key.publicKey(), '1'), {
  fee: '100',
  networkPassphrase: Networks.TESTNET,
})
  .addOperation(
    Operation.payment({ destination: key.publicKey(), asset: Asset.native(), amount: '1' }),
  )
  .setTimeout(60)
  .build();
tx.sign(key);
const HASH = Buffer.from(tx.hash()).toString('hex');

type Send = rpc.Server['sendTransaction'];
type Get = rpc.Server['getTransaction'];
/** Plays the given answers in order (an Error is thrown), then repeats the last one. */
function server(sends: (string | Error)[], gets: (string | Error)[]) {
  const play = (steps: (string | Error)[]) => {
    let i = 0;
    return () => {
      const step = steps[Math.min(i++, steps.length - 1)];
      return step instanceof Error ? Promise.reject(step) : Promise.resolve({ status: step });
    };
  };
  return {
    sendTransaction: vi.fn(play(sends) as unknown as Send),
    getTransaction: vi.fn(play(gets) as unknown as Get),
  };
}

describe('isDropped', () => {
  it('is true for no answer or an overloaded server, false for a real answer', () => {
    expect(isDropped(drop())).toBe(true);
    expect(isDropped(new TypeError('fetch failed'))).toBe(true);
    expect(isDropped(answered(503))).toBe(true);
    expect(isDropped(answered(429))).toBe(true);
    expect(isDropped(answered(400))).toBe(false);
    expect(isDropped(new Error('Account not found'))).toBe(false);
    expect(isDropped({ code: 404 })).toBe(false);
  });
});

describe('submitAndWait', () => {
  it('reports success when a call drops while waiting (the revoke that looked failed)', async () => {
    const s = server(['PENDING'], ['NOT_FOUND', drop(), 'SUCCESS']);
    expect(await submitAndWait(s, tx, 0)).toEqual({ hash: HASH, status: 'success' });
    expect(s.sendTransaction).toHaveBeenCalledTimes(1);
  });

  it('resends only the same signed transaction', async () => {
    const s = server([drop(), 'DUPLICATE'], ['SUCCESS']);
    expect((await submitAndWait(s, tx, 0)).status).toBe('success');
    expect(s.sendTransaction.mock.calls.map(([sent]) => sent)).toEqual([tx, tx]);
  });

  it('asks the chain when a resend errors or every send dropped: the first copy may have landed', async () => {
    expect((await submitAndWait(server([drop(), 'ERROR'], ['SUCCESS']), tx, 0)).status).toBe(
      'success',
    );
    expect((await submitAndWait(server([drop()], ['SUCCESS']), tx, 0)).status).toBe('success');
  });

  it('says rejected, busy, failed or unknown, and never calls an unknown one failed', async () => {
    expect((await submitAndWait(server(['ERROR'], ['NOT_FOUND']), tx, 0)).status).toBe('rejected');
    expect((await submitAndWait(server(['TRY_AGAIN_LATER'], ['NOT_FOUND']), tx, 0)).status).toBe(
      'busy',
    );
    expect((await submitAndWait(server(['PENDING'], ['FAILED']), tx, 0)).status).toBe('failed');
    expect((await submitAndWait(server(['PENDING'], [drop()]), tx, 0)).status).toBe('unknown');
  });
});

describe('describeError', () => {
  it('gives the network code but never the request', () => {
    const e = Object.assign(new Error('fetch failed', { cause: { code: 'ECONNRESET' } }), {
      config: { data: 'signed-entry' },
    });
    expect(describeError(e)).toBe('Error: fetch failed (ECONNRESET)');
  });
});
