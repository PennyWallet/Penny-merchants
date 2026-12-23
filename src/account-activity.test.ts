import { describe, expect, it } from 'vitest';
import { recentOperations } from './account-activity.js';

const FAUCET = 'GFAUCET';
/** The fields Horizon testnet returned for a faucet claim on 2026-12-23 (tx cd8be2c5…132e), shortened addresses. */
const claim = {
  id: '27462836934459393',
  type: 'invoke_host_function',
  created_at: '2026-12-23T02:56:47Z',
  transaction_successful: true,
  asset_balance_changes: [
    { asset_code: 'USDC', type: 'transfer', from: FAUCET, to: 'CWALLET', amount: '2.0000000' },
  ],
};
const answering = (body: unknown, status = 200) => {
  const urls: string[] = [];
  const fetcher = ((url: URL) => {
    urls.push(String(url));
    return Promise.resolve(Response.json(body, { status }));
  }) as typeof fetch;
  return { fetcher, urls };
};

describe('recentOperations', () => {
  it('reads when, whether it succeeded, and who was paid', async () => {
    const incoming = {
      ...claim,
      transaction_successful: false,
      asset_balance_changes: [{ type: 'transfer', from: 'GOTHER', to: FAUCET }],
    };
    const h = answering({ _embedded: { records: [claim, incoming] } });
    expect(await recentOperations('https://horizon.test/', FAUCET, 20, h.fetcher)).toEqual([
      { at: Date.parse('2026-12-23T02:56:47Z'), successful: true, paid: ['CWALLET'] },
      { at: Date.parse('2026-12-23T02:56:47Z'), successful: false, paid: [] },
    ]);
    expect(h.urls).toEqual([
      'https://horizon.test/accounts/GFAUCET/operations?order=desc&limit=20&include_failed=true',
    ]);
  });

  it('accepts null balance changes, as Horizon sends for a relayed deploy', async () => {
    const deploy = { ...claim, asset_balance_changes: null };
    const h = answering({ _embedded: { records: [deploy] } });
    expect(await recentOperations('https://horizon.test', FAUCET, 1, h.fetcher)).toMatchObject([
      { successful: true, paid: [] },
    ]);
  });

  it('throws on an error status or an unexpected body', async () => {
    await expect(
      recentOperations('https://horizon.test', FAUCET, 1, answering({}, 503).fetcher),
    ).rejects.toThrow('503');
    await expect(
      recentOperations('https://horizon.test', FAUCET, 1, answering({ nope: 1 }).fetcher),
    ).rejects.toThrow();
  });
});
