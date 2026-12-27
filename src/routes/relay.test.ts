import { Address, Keypair, rpc, StrKey, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { VALID } from '../../test/test-env.js';
import { parseServerEnv } from '../env.js';
import { vercelVisitor } from '../visitor-limit.js';
import {
  RELAY_MAX_PER_VISITOR,
  RELAY_MAX_PER_WINDOW,
  RELAY_WINDOW_MS,
  RelayError,
  relayRoutes,
  rpcRelayChain,
  type RelayChain,
} from './relay.js';

const env = parseServerEnv(VALID);
const ACCOUNT_WASM = env.config.accountWasmHash;
const OTHER_WASM = 'ab'.repeat(32);
const WALLET = 'CD6V3XROGIJSNCVNI2HHZK5MCEM26PV2YUZLP7GVI5TXYJUGUGG46DOP';
const HASH = 'f'.repeat(64);

const deploy = (wasmHex: string) =>
  xdr.HostFunction.hostFunctionTypeCreateContractV2(
    new xdr.CreateContractArgsV2({
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: new Address(Keypair.random().publicKey()).toScAddress(),
          salt: new Uint8Array(32),
        }),
      ),
      executable: xdr.ContractExecutable.contractExecutableWasm(wasmHex),
      constructorArgs: [],
    }),
  ).toXDR('base64');

const invoke = (contract: string) =>
  xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: new Address(contract).toScAddress(),
      functionName: 'add_context_rule',
      args: [],
    }),
  ).toXDR('base64');

const authEntry = (credentials: xdr.SorobanCredentials) =>
  new xdr.SorobanAuthorizationEntry({
    credentials,
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: new Address(WALLET).toScAddress(),
          functionName: 'add_context_rule',
          args: [],
        }),
      ),
      subInvocations: [],
    }),
  }).toXDR('base64');
/** What the kit sends: an entry the wallet itself signed. */
const SIGNED = authEntry(
  xdr.SorobanCredentials.sorobanCredentialsAddress(
    new xdr.SorobanAddressCredentials({
      address: new Address(WALLET).toScAddress(),
      nonce: 1n,
      signatureExpirationLedger: 1,
      signature: xdr.ScVal.scvVoid(),
    }),
  ),
);
const AS_SPONSOR = authEntry(xdr.SorobanCredentials.sorobanCredentialsSourceAccount());
const AUTH = [SIGNED];

function fakeChain(over: Partial<RelayChain> = {}) {
  const submit = vi.fn<RelayChain['submit']>(() => Promise.resolve({ hash: HASH }));
  const prepay = vi.fn<RelayChain['prepay']>(() => Promise.resolve());
  const chain: RelayChain = {
    wasmHashOf: (id) => Promise.resolve(id === WALLET ? ACCOUNT_WASM : undefined),
    sentSince: () => Promise.resolve(0),
    submit,
    prepay,
    ...over,
  };
  return { chain, submit, prepay };
}

const post = (app: ReturnType<typeof relayRoutes>, body: unknown) =>
  app.request('/relay', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: env.config.pwaOrigin },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

async function result(res: Response) {
  return {
    status: res.status,
    body: (await res.json()) as {
      success: boolean;
      error?: string | null;
      data?: { hash?: string; status?: string; code?: string };
    },
  };
}

describe('POST /relay', () => {
  it('sponsors a deploy of the account WASM and answers in the shape the kit reads', async () => {
    const { chain, submit } = fakeChain();
    const { status, body } = await result(
      await post(relayRoutes(env, { chain }), { func: deploy(ACCOUNT_WASM), auth: AUTH }),
    );
    expect(status).toBe(200);
    expect(body).toEqual({ success: true, data: { hash: HASH, status: 'confirmed' }, error: null });
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('sponsors a call into a contract running the account WASM', async () => {
    const { chain, submit } = fakeChain();
    const { status } = await result(
      await post(relayRoutes(env, { chain }), { func: invoke(WALLET), auth: AUTH }),
    );
    expect(status).toBe(200);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a deploy of another WASM', () => deploy(OTHER_WASM)],
    ['a call into another contract (e.g. the USDC SAC)', () => invoke(env.config.usdcSac)],
    [
      'a WASM upload',
      () =>
        xdr.HostFunction.hostFunctionTypeUploadContractWasm(
          new Uint8Array([0, 97, 115, 109]),
        ).toXDR('base64'),
    ],
  ])('refuses %s without submitting', async (_name, func) => {
    const { chain, submit } = fakeChain();
    const { status, body } = await result(
      await post(relayRoutes(env, { chain }), { func: func(), auth: AUTH }),
    );
    expect(status).toBe(400);
    expect(body).toMatchObject({ success: false, data: { code: 'UNSUPPORTED_FUNCTION' } });
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([
    ['a signed transaction ({xdr} mode)', { xdr: 'AAAA' }, 'INVALID_PARAMS'],
    ['malformed func XDR', { func: 'not-xdr', auth: AUTH }, 'INVALID_XDR'],
    ['malformed auth XDR', { func: 'FUNC', auth: ['not-xdr'] }, 'INVALID_XDR'],
    ['extra fields', { func: 'FUNC', auth: AUTH, fee: '1' }, 'INVALID_PARAMS'],
    ['non-JSON', 'hello', 'INVALID_PARAMS'],
    ['too many auth entries', { func: 'FUNC', auth: Array<string>(9).fill('A') }, 'INVALID_PARAMS'],
  ])('rejects %s', async (_name, raw, code) => {
    const { chain, submit } = fakeChain();
    const body =
      typeof raw === 'object' && 'func' in raw && raw.func === 'FUNC'
        ? { ...raw, func: deploy(ACCOUNT_WASM) }
        : raw;
    const res = await result(await post(relayRoutes(env, { chain }), body));
    expect(res.status).toBe(400);
    expect(res.body.data?.code).toBe(code);
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([
    ["the sponsor's own authority", [AS_SPONSOR]],
    ["the sponsor's authority beside a signed entry", [SIGNED, AS_SPONSOR]],
    ['no auth entries (the simulation would fill them in)', []],
  ])('refuses %s without submitting', async (_name, auth) => {
    const { chain, submit } = fakeChain();
    for (const func of [invoke(WALLET), deploy(ACCOUNT_WASM)]) {
      const { status, body } = await result(
        await post(relayRoutes(env, { chain }), { func, auth }),
      );
      expect(status).toBe(400);
      expect(body.data?.code).toBe('INVALID_PARAMS');
    }
    expect(submit).not.toHaveBeenCalled();
  });

  it('is off without a sponsor key: 503 RELAYER_UNAVAILABLE', async () => {
    const { status, body } = await result(
      await post(relayRoutes(env, undefined), { func: deploy(ACCOUNT_WASM), auth: AUTH }),
    );
    expect(status).toBe(503);
    expect(body.data?.code).toBe('RELAYER_UNAVAILABLE');
  });

  it('passes the chain error code through, and hides unexpected errors', async () => {
    const sim = fakeChain({
      submit: () => Promise.reject(new RelayError('SIMULATION_FAILED', 'Simulation failed')),
    });
    const a = await result(
      await post(relayRoutes(env, { chain: sim.chain }), {
        func: deploy(ACCOUNT_WASM),
        auth: AUTH,
      }),
    );
    expect(a.status).toBe(400);
    expect(a.body.data?.code).toBe('SIMULATION_FAILED');

    const boom = fakeChain({ submit: () => Promise.reject(new Error('secret internals')) });
    const res = await post(relayRoutes(env, { chain: boom.chain }), {
      func: deploy(ACCOUNT_WASM),
      auth: AUTH,
    });
    const text = await res.text();
    expect(res.status).toBe(503);
    expect(text).toContain('RELAYER_UNAVAILABLE');
    expect(text).not.toContain('secret internals');
  });

  it(`rate-limits to ${RELAY_MAX_PER_WINDOW} per window, then recovers`, async () => {
    let t = 1_000_000;
    const { chain } = fakeChain();
    const app = relayRoutes(env, { chain, now: () => t });
    const body = { func: deploy(ACCOUNT_WASM), auth: AUTH };
    for (let i = 0; i < RELAY_MAX_PER_WINDOW; i++) expect((await post(app, body)).status).toBe(200);
    const limited = await post(app, body);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('60');
    t += RELAY_WINDOW_MS;
    expect((await post(app, body)).status).toBe(200);
  });

  it(`allows one visitor ${RELAY_MAX_PER_VISITOR} per window and leaves the rest for others`, async () => {
    const { chain, submit } = fakeChain();
    const app = relayRoutes(env, { chain, now: () => 0, visitorOf: vercelVisitor });
    const send = async (ip: string) =>
      (
        await app.request('/relay', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-real-ip': ip },
          body: JSON.stringify({ func: deploy(ACCOUNT_WASM), auth: AUTH }),
        })
      ).status;
    for (let i = 0; i < RELAY_MAX_PER_VISITOR; i++) expect(await send('203.0.113.1')).toBe(200);
    for (let i = 0; i < 15; i++) expect(await send('203.0.113.1')).toBe(429);
    expect(submit).toHaveBeenCalledTimes(RELAY_MAX_PER_VISITOR);
    expect(await send('203.0.113.2')).toBe(200);
  });

  it('counts what other server instances sent: refused at the limit, allowed one below, and survives a failed read', async () => {
    const body = { func: deploy(ACCOUNT_WASM), auth: AUTH };
    const status = async (sentSince: RelayChain['sentSince']) =>
      (await post(relayRoutes(env, { chain: fakeChain({ sentSince }).chain }), body)).status;
    expect(await status(() => Promise.resolve(RELAY_MAX_PER_WINDOW))).toBe(429);
    expect(await status(() => Promise.resolve(RELAY_MAX_PER_WINDOW - 1))).toBe(200);
    expect(await status(() => Promise.reject(new Error('horizon down')))).toBe(200);
  });

  describe('a device limited to approved sellers (D48)', () => {
    const SELLERS = StrKey.encodeContract(new Uint8Array(32).fill(6) as never);
    const addDevice = (policy: string) =>
      xdr.HostFunction.hostFunctionTypeInvokeContract(
        new xdr.InvokeContractArgs({
          contractAddress: new Address(WALLET).toScAddress(),
          functionName: 'add_context_rule',
          args: [
            ...[1, 2, 3, 4].map(() => xdr.ScVal.scvVoid()),
            xdr.ScVal.scvMap([
              new xdr.ScMapEntry({ key: new Address(policy).toScVal(), val: xdr.ScVal.scvVoid() }),
            ]),
          ],
        }),
      ).toXDR('base64');
    const touched = [
      xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: new Address(WALLET).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
        }),
      ),
    ];
    const submit = () => Promise.resolve({ hash: HASH, touched });

    it('has its storage paid ahead before the answer, and no other device does', async () => {
      const { chain, prepay } = fakeChain({ submit });
      const app = relayRoutes(env, { chain });
      expect((await post(app, { func: addDevice(SELLERS), auth: AUTH })).status).toBe(200);
      expect(prepay).toHaveBeenCalledOnce();
      expect(prepay.mock.calls[0]?.[0]).toHaveLength(2);
      const limited = addDevice(env.config.spendingLimitPolicy);
      for (const func of [limited, invoke(WALLET), deploy(ACCOUNT_WASM)])
        expect((await post(app, { func, auth: AUTH })).status).toBe(200);
      expect(prepay).toHaveBeenCalledOnce();
    });

    it('is still added when that fails, and nothing is paid ahead when adding it fails', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const prepay = vi.fn(() => Promise.reject(new RelayError('SIMULATION_FAILED', 'x')));
      const ok = await result(
        await post(relayRoutes(env, { chain: fakeChain({ submit, prepay }).chain }), {
          func: addDevice(SELLERS),
          auth: AUTH,
        }),
      );
      expect(ok.body).toMatchObject({ success: true, data: { hash: HASH } });
      expect(prepay).toHaveBeenCalledOnce();

      const failing = fakeChain({
        submit: () => Promise.reject(new RelayError('ONCHAIN_FAILED', 'x')),
      });
      await post(relayRoutes(env, { chain: failing.chain }), {
        func: addDevice(SELLERS),
        auth: AUTH,
      });
      expect(failing.prepay).not.toHaveBeenCalled();
      vi.restoreAllMocks();
    });

    it('does not hold up the answer when the network is slow: the device is already added', async () => {
      const { chain } = fakeChain({ submit, prepay: () => new Promise<never>(() => undefined) });
      const app = relayRoutes(env, { chain, payAheadWaitMs: 5 });
      const { body } = await result(await post(app, { func: addDevice(SELLERS), auth: AUTH }));
      expect(body).toMatchObject({ success: true, data: { hash: HASH } });
    });

    it('finishes before the next request is sent: one sponsor account, one sequence number', async () => {
      const order: string[] = [];
      let release = () => {};
      const { chain } = fakeChain({
        submit: () => (order.push('submit'), Promise.resolve({ hash: HASH, touched })),
        prepay: () => (
          order.push('prepay'),
          new Promise<void>((resolve) => {
            release = () => {
              order.push('paid');
              resolve();
            };
          })
        ),
      });
      const app = relayRoutes(env, { chain });
      const first = post(app, { func: addDevice(SELLERS), auth: AUTH });
      const second = post(app, { func: invoke(WALLET), auth: AUTH });
      await vi.waitFor(() => expect(order).toEqual(['submit', 'prepay']));
      release();
      await Promise.all([first, second]);
      expect(order).toEqual(['submit', 'prepay', 'paid', 'submit']);
    });
  });

  it('submits one at a time (one sponsor account, one sequence number)', async () => {
    let active = 0;
    let maxActive = 0;
    const { chain } = fakeChain({
      submit: async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 10));
        active--;
        return { hash: HASH };
      },
    });
    const app = relayRoutes(env, { chain });
    const body = { func: deploy(ACCOUNT_WASM), auth: AUTH };
    const all = await Promise.all([post(app, body), post(app, body), post(app, body)]);
    expect(all.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(maxActive).toBe(1);
  });

  it('allows the PWA origin only (CORS)', async () => {
    const app = relayRoutes(env, fakeChain());
    const pre = (origin: string) =>
      app.request('/relay', {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
      });
    expect((await pre(env.config.pwaOrigin)).headers.get('Access-Control-Allow-Origin')).toBe(
      env.config.pwaOrigin,
    );
    expect((await pre('https://evil.example')).headers.get('Access-Control-Allow-Origin')).not.toBe(
      'https://evil.example',
    );
  });
});

describe('rpcRelayChain.wasmHashOf', () => {
  it('says "no such contract" only for a not-found answer, never for an RPC outage', async () => {
    const read = vi.spyOn(rpc.Server.prototype, 'getContractData');
    const chain = rpcRelayChain(env, Keypair.random().secret());
    read.mockRejectedValueOnce({ code: 404, message: 'Contract data not found' });
    expect(await chain.wasmHashOf(WALLET)).toBeUndefined();
    read.mockRejectedValueOnce(new Error('fetch failed'));
    await expect(chain.wasmHashOf(WALLET)).rejects.toMatchObject({ code: 'RELAYER_UNAVAILABLE' });
    read.mockRestore();
  });
});
