import { Keypair, rpc } from '@stellar/stellar-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { repeatDroppedReads, retryingFetch } from './rpc-fetch.js';

const RPC = 'https://rpc.example';
const call = (method: string) => ({
  method: 'POST',
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method }),
});
const drop = () => new TypeError('fetch failed');

/** Plays answers in order; an Error is thrown. */
function setup(...answers: (Response | Error)[]) {
  const real = vi.fn<typeof fetch>();
  for (const a of answers)
    if (a instanceof Error) real.mockRejectedValueOnce(a);
    else real.mockResolvedValueOnce(a);
  return { real, get: retryingFetch(real, [RPC], { delayMs: 0, timeoutMs: 20 }) };
}

afterEach(() => vi.unstubAllGlobals());

describe('retryingFetch', () => {
  it('repeats a read that dropped or met an overloaded server', async () => {
    const { real, get } = setup(drop(), new Response('', { status: 503 }), new Response('ok'));
    expect(await (await get(RPC, call('getLedgerEntries'))).text()).toBe('ok');
    expect(real).toHaveBeenCalledTimes(3);
  });

  it('repeats a read whose answer was cut off, or that never answered', async () => {
    const cut = new Response(new ReadableStream({ start: (c) => c.error(drop()) }));
    const { real, get } = setup(cut, new Response('ok'));
    expect(await (await get(RPC, call('getTransaction'))).text()).toBe('ok');
    expect(real).toHaveBeenCalledTimes(2);

    const hung = setup();
    hung.real.mockImplementationOnce(
      (_, init) =>
        new Promise((_ok, no) => {
          init?.signal?.addEventListener('abort', () => no(new Error('timed out')));
        }),
    );
    hung.real.mockResolvedValueOnce(new Response('ok'));
    expect(await (await hung.get(RPC, call('getHealth'))).text()).toBe('ok');
  });

  it('gives up after three tries, and passes a real answer on at once', async () => {
    const down = setup(drop(), drop(), drop(), new Response('late'));
    await expect(down.get(RPC, call('getHealth'))).rejects.toThrow('fetch failed');
    expect(down.real).toHaveBeenCalledTimes(3);
    const bad = setup(new Response('no', { status: 400 }));
    expect((await bad.get(RPC, call('getHealth'))).status).toBe(400);
    expect(bad.real).toHaveBeenCalledTimes(1);
  });

  it('never repeats a send, an unreadable request, or a call to anyone else', async () => {
    for (const [url, init] of [
      [RPC, call('sendTransaction')],
      [RPC, { method: 'POST', body: '[{"method":"getHealth"}]' }],
      [RPC, { method: 'POST', body: 'x' }],
      ['https://shop.example/', { method: 'GET' }],
    ] as const) {
      const { real, get } = setup(drop(), new Response('second'));
      await expect(get(url, init)).rejects.toThrow('fetch failed');
      expect(real).toHaveBeenCalledTimes(1);
    }
  });

  it("works under the Stellar SDK: a dropped lookup no longer reads as 'Account not found'", async () => {
    const answer = () => Response.json({ jsonrpc: '2.0', id: 1, result: { status: 'healthy' } });
    const { real, get } = setup(drop(), answer());
    vi.stubGlobal('fetch', get);
    expect((await new rpc.Server(RPC).getHealth()).status).toBe('healthy');
    expect(real).toHaveBeenCalledTimes(2);

    const down = setup(drop(), drop(), drop());
    vi.stubGlobal('fetch', down.get);
    const address = Keypair.random().publicKey();
    await expect(new rpc.Server(RPC).getAccount(address)).rejects.toThrow('Account not found');
    expect(down.real).toHaveBeenCalledTimes(3);
  });
});

describe('repeatDroppedReads', () => {
  it('gives a silent Horizon one second for ledger times, not three tries, and still repeats the rest', async () => {
    const horizonUrl = 'https://horizon.example';
    const real = vi.fn<typeof fetch>((input, init) =>
      (input as Request).url.includes('/ledgers')
        ? new Promise((_ok, no) => {
            init?.signal?.addEventListener('abort', () => no(init.signal?.reason));
          })
        : Promise.reject(drop()),
    );
    vi.stubGlobal('fetch', real);
    repeatDroppedReads({ rpcUrl: RPC, horizonUrl });

    const started = Date.now();
    await expect(fetch(`${horizonUrl}/ledgers?limit=20&order=desc`)).rejects.toThrow(/timeout/i);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(real).toHaveBeenCalledTimes(1);

    await expect(fetch(RPC, call('getHealth'))).rejects.toThrow('fetch failed');
    expect(real).toHaveBeenCalledTimes(4);
  });
});
