import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  rpc,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  describeError,
  isDropped,
  retryWhenTaken,
  submitAndWait,
  type SubmitStatus,
} from './chain-calls.js';
import { accountAt } from '../test/ledger-account.js';

afterEach(() => vi.restoreAllMocks());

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
type Read = rpc.Server['getLedgerEntries'];
type Step = string | object | Error;
/** `tx` was built on account number 1, so it needs 2. */
const FREE = accountAt(key.publicKey(), 1n, 100);
const USED = accountAt(key.publicKey(), 2n, 101);
/** Plays the given answers in order (an Error is thrown), then repeats the last one. */
function server(sends: Step[], gets: Step[], accounts: Step[] = [FREE]) {
  const play = (steps: Step[]) => {
    let i = 0;
    return () => {
      const step = steps[Math.min(i++, steps.length - 1)];
      if (step instanceof Error) return Promise.reject(step);
      return Promise.resolve(typeof step === 'string' ? { status: step } : step);
    };
  };
  return {
    sendTransaction: vi.fn(play(sends) as unknown as Send),
    getTransaction: vi.fn(play(gets) as unknown as Get),
    getLedgerEntries: vi.fn(play(accounts) as unknown as Read),
  };
}
const missingAt = (latestLedger: number) => ({ status: 'NOT_FOUND', latestLedger });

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

  it('says rejected, failed or unknown, and never calls an unknown one failed', async () => {
    expect((await submitAndWait(server(['ERROR'], ['NOT_FOUND']), tx, 0)).status).toBe('rejected');
    expect((await submitAndWait(server(['PENDING'], ['FAILED']), tx, 0)).status).toBe('failed');
    expect((await submitAndWait(server(['PENDING'], [drop()]), tx, 0)).status).toBe('unknown');
  });
});

describe('a transaction whose account number another server used', () => {
  const statusOf = async (s: ReturnType<typeof server>) => (await submitAndWait(s, tx, 0)).status;
  const badNumber = { status: 'ERROR', errorResult: { result: { type: 'txBadSeq' } } };

  it('is taken when the network refuses the number', async () => {
    expect(await statusOf(server(['TRY_AGAIN_LATER'], ['SUCCESS']))).toBe('taken');
    expect(await statusOf(server([badNumber], ['SUCCESS']))).toBe('taken');
  });

  it('is decided by the chain when an earlier copy may have been sent', async () => {
    expect(await statusOf(server([drop(), 'TRY_AGAIN_LATER'], ['SUCCESS']))).toBe('success');
    expect(await statusOf(server([drop(), badNumber], [missingAt(101)], [USED]))).toBe('taken');
  });

  it('is taken once the number is used and the transaction is not in that ledger', async () => {
    const s = server(['PENDING'], [missingAt(100), missingAt(101)], [FREE, USED]);
    expect(await statusOf(s)).toBe('taken');
    // Once with the number free, then twice with it used.
    expect(s.getTransaction).toHaveBeenCalledTimes(3);
  });

  it('is not taken when its own landing used the number, however far behind a server is', async () => {
    const behind = Array.from({ length: 5 }, () => missingAt(100));
    expect(await statusOf(server(['PENDING'], [...behind, 'SUCCESS'], [USED]))).toBe('success');
    expect(await statusOf(server(['PENDING'], [missingAt(101), 'SUCCESS'], [USED]))).toBe(
      'success',
    );
  });

  it('stays unknown while the number is free or the account cannot be read', async () => {
    expect(await statusOf(server(['PENDING'], [missingAt(500)], [FREE]))).toBe('unknown');
    expect(await statusOf(server(['PENDING'], [missingAt(500)], [new Error('odd answer')]))).toBe(
      'unknown',
    );
  });
});

describe('retryWhenTaken', () => {
  const quiet = () => vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const now = { delayMs: 0, forMs: 5_000 };

  it('tries again only while the transaction is taken', async () => {
    quiet();
    const attempt = vi.fn<() => Promise<{ status: SubmitStatus; tx: number }>>();
    attempt.mockResolvedValueOnce({ status: 'taken', tx: 1 });
    attempt.mockResolvedValueOnce({ status: 'taken', tx: 2 });
    attempt.mockResolvedValueOnce({ status: 'success', tx: 3 });
    expect(await retryWhenTaken(attempt, now)).toEqual({ status: 'success', tx: 3 });
    expect(attempt).toHaveBeenCalledTimes(3);
  });

  it.each(['success', 'failed', 'rejected', 'unknown'] as const)(
    'never repeats a %s one',
    async (status) => {
      const attempt = vi.fn(() => Promise.resolve({ status }));
      expect(await retryWhenTaken(attempt, now)).toEqual({ status });
      expect(attempt).toHaveBeenCalledTimes(1);
    },
  );

  it('starts no new try once the time is up', async () => {
    const attempt = vi.fn(() => Promise.resolve({ status: 'taken' as const }));
    expect(await retryWhenTaken(attempt, { delayMs: 0, forMs: 0 })).toEqual({ status: 'taken' });
    expect(attempt).toHaveBeenCalledTimes(1);
  });
});

describe('describeError', () => {
  it('gives the network code but never the request', () => {
    const e = Object.assign(new Error('fetch failed', { cause: { code: 'ECONNRESET' } }), {
      config: { data: 'signed-entry' },
    });
    expect(describeError(e)).toBe('Error: fetch failed (ECONNRESET)');
  });

  it("names the RPC's own errors, which the SDK throws as plain objects", () => {
    expect(describeError({ code: -32603, message: 'internal error' })).toBe(
      'RPC error -32603: internal error',
    );
    expect(describeError('odd')).toBe('unknown error');
  });
});
