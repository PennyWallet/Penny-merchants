/**
 * POST /rpc (D25): forwards one allowed JSON-RPC call unchanged; refuses other methods, batches, junk and
 * oversize bodies before any upstream call; CORS is the PWA (and configured extension) only.
 *
 * Roadmap: R9.10
 */
import { describe, expect, it, vi } from 'vitest';
import { VALID } from '../../test/test-env.js';
import { parseServerEnv } from '../env.js';
import { MAX_RPC_BODY, rpcRoutes } from './rpc.js';

const env = parseServerEnv(VALID);

function setup(
  answer: () => Promise<Response> = () =>
    Promise.resolve(new Response('{"jsonrpc":"2.0","id":1,"result":{"sequence":5}}')),
) {
  const forward = vi.fn((_body: string) => answer());
  const app = rpcRoutes(env, { forward });
  const post = (body: string, headers: Record<string, string> = {}) =>
    app.request('/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body,
    });
  return { forward, post };
}

describe('POST /rpc', () => {
  it('forwards an allowed call and returns the upstream answer as is', async () => {
    const s = setup();
    const res = await s.post('{"jsonrpc":"2.0","id":1,"method":"getLatestLedger"}');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ jsonrpc: '2.0', id: 1, result: { sequence: 5 } });
    expect(JSON.parse(s.forward.mock.calls[0]?.[0] ?? '{}')).toEqual({
      jsonrpc: '2.0',
      id: 1,
      method: 'getLatestLedger',
    });
  });

  it('passes params through for simulate and send', async () => {
    const s = setup();
    await s.post(
      '{"jsonrpc":"2.0","id":"a","method":"sendTransaction","params":{"transaction":"AAAA"}}',
    );
    expect(JSON.parse(s.forward.mock.calls[0]?.[0] ?? '{}')).toMatchObject({
      params: { transaction: 'AAAA' },
    });
  });

  it('refuses other methods, batches and junk without calling upstream', async () => {
    const s = setup();
    for (const body of [
      '{"jsonrpc":"2.0","id":1,"method":"requestAirdrop"}',
      '[{"jsonrpc":"2.0","id":1,"method":"getHealth"}]',
      '{"id":1,"method":"getHealth"}',
      'not json',
    ]) {
      expect((await s.post(body)).status).toBeGreaterThanOrEqual(400);
    }
    expect(s.forward).not.toHaveBeenCalled();
  });

  it('refuses a body over 256 KiB; exactly the limit is still read', async () => {
    const s = setup();
    const pad = (n: number) =>
      `{"jsonrpc":"2.0","id":1,"method":"getHealth","params":"${'x'.repeat(n)}"}`;
    const base = pad(0).length;
    expect((await s.post(pad(MAX_RPC_BODY - base + 1))).status).toBe(413);
    expect((await s.post(pad(MAX_RPC_BODY - base))).status).toBe(200);
    expect(s.forward).toHaveBeenCalledTimes(1);
  });

  it('an unreachable or failing upstream is a 502, never a hang', async () => {
    expect(
      (
        await setup(() => Promise.reject(new Error('down'))).post(
          '{"jsonrpc":"2.0","id":1,"method":"getHealth"}',
        )
      ).status,
    ).toBe(502);
    expect(
      (
        await setup(() => Promise.resolve(new Response('busy', { status: 429 }))).post(
          '{"jsonrpc":"2.0","id":1,"method":"getHealth"}',
        )
      ).status,
    ).toBe(502);
  });

  it('allows the PWA origin only (CORS)', async () => {
    const s = setup();
    const ok = await s.post('{"jsonrpc":"2.0","id":1,"method":"getHealth"}', {
      Origin: new URL(env.config.pwaOrigin).origin,
    });
    expect(ok.headers.get('access-control-allow-origin')).toBe(
      new URL(env.config.pwaOrigin).origin,
    );
    const other = await s.post('{"jsonrpc":"2.0","id":1,"method":"getHealth"}', {
      Origin: 'https://evil.test',
    });
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
  });
});
