import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { generatePrivateKey } from 'viem/accounts';
import { BASE_NETWORK, ENV_KEYS, USDC_ASSET } from './policy.js';
import { buildServer, DISCOVERY_CHANNEL } from './server.js';
import type { BuildServerOptions } from './server.js';

const PAY_TO = '0x40e5A6647803c2DD686049dcDC5F9c34817D7a7F';

/** A faithful (trimmed) copy of the live counter's `/v1/ping` 402 body. */
function pingChallenge(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    x402Version: 2,
    error: 'PAYMENT-SIGNATURE header is required',
    resource: { url: 'https://mimirapi.com/v1/ping', mimeType: 'application/json' },
    accepts: [
      {
        scheme: 'exact',
        network: BASE_NETWORK,
        amount: '1000',
        payTo: PAY_TO,
        maxTimeoutSeconds: 60,
        asset: USDC_ASSET,
        extra: { name: 'USD Coin', version: '2' },
        ...overrides,
      },
    ],
  };
}

const RECEIPT = {
  success: true,
  transaction: `0x${'ab'.repeat(32)}`,
  network: BASE_NETWORK,
  payer: '0x1111111111111111111111111111111111111111',
};

interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

/** A scripted fetch: returns the queued responses in order and records every call. */
function scriptedFetch(responses: Response[]): {
  fetch: typeof globalThis.fetch;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const impl: typeof globalThis.fetch = (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers: { ...(init?.headers as Record<string, string> | undefined) },
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    const next = responses.shift();
    if (!next) throw new Error('scripted fetch exhausted');
    return Promise.resolve(next);
  };
  return { fetch: impl, calls };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

interface ContentBlock {
  type: string;
  text: string;
}

interface CallResult {
  content: ContentBlock[];
  isError?: boolean;
}

async function connect(options: BuildServerOptions) {
  const built = buildServer(options);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-host', version: '0.0.0' });
  await Promise.all([built.server.connect(serverTransport), client.connect(clientTransport)]);
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<CallResult> =>
    (await client.callTool({ name, arguments: args })) as unknown as CallResult;
  return { built, client, call };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('tools/list', () => {
  it('exposes exactly the 13 default tools — sendSms absent by default', async () => {
    const { client } = await connect({ env: {} });
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(13);
    expect(tools.map((tool) => tool.name)).not.toContain('sendSms');
    const ping = tools.find((tool) => tool.name === 'ping');
    expect(ping?.description).toContain('$0.001');
  });

  it('exposes sendSms only under MIMIRAPI_ENABLE_SMS=true', async () => {
    const { client } = await connect({ env: { [ENV_KEYS.enableSms]: 'true' } });
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(14);
    expect(tools.map((tool) => tool.name)).toContain('sendSms');
  });

  it('honors the tool allowlist', async () => {
    const { client } = await connect({ env: { [ENV_KEYS.toolAllowlist]: 'ping,catalog' } });
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(['catalog', 'ping']);
  });
});

describe('buildServer configuration failures (fail loudly at startup)', () => {
  it('throws on an unknown allowlist name', () => {
    expect(() => buildServer({ env: { [ENV_KEYS.toolAllowlist]: 'nope' } })).toThrow(
      /unknown tool/,
    );
  });

  it('throws on an unparseable ceiling', () => {
    expect(() => buildServer({ env: { [ENV_KEYS.maxPriceUsd]: 'cheap' } })).toThrow(
      /positive number/,
    );
  });

  it('throws on a malformed buyer key without echoing it', () => {
    const bogus = 'not-a-real-key';
    let thrown: Error | undefined;
    try {
      buildServer({ env: { [ENV_KEYS.buyerKey]: bogus } });
    } catch (cause) {
      thrown = cause as Error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown!.message).not.toContain(bogus);
    expect(thrown!.message).toContain(`length ${bogus.length}`);
  });
});

describe('free tools', () => {
  it('serves catalog without any payment machinery', async () => {
    const { fetch, calls } = scriptedFetch([json({ service: 'mimirapi', skus: [] })]);
    const { call } = await connect({ env: {}, fetch });
    const result = await call('catalog');
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content[0]!.text)).toEqual({ service: 'mimirapi', skus: [] });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://mimirapi.com/v1/catalog');
    expect(result.content).toHaveLength(1); // no settlement block on a free call
  });

  it('surfaces counter errors as MCP tool errors', async () => {
    const { fetch } = scriptedFetch([json({ error: 'boom', message: 'it broke' }, 500)]);
    const { call } = await connect({ env: {}, fetch });
    const result = await call('health');
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('HTTP 500');
    expect(result.content[0]!.text).toContain('boom');
  });

  it('surfaces transport failures as MCP tool errors', async () => {
    const failingFetch: typeof globalThis.fetch = () => Promise.reject(new Error('ECONNREFUSED'));
    const { call } = await connect({ env: {}, fetch: failingFetch });
    const result = await call('health');
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('network_error');
  });
});

describe('the paid x402 round trip', () => {
  it('pays a compliant 402 and returns the result plus the settlement receipt', async () => {
    const key = generatePrivateKey();
    const receiptHeader = btoa(JSON.stringify(RECEIPT));
    const { fetch, calls } = scriptedFetch([
      json(pingChallenge(), 402),
      json({ pong: true, sku: 'ping', ts: '2026-08-18T00:00:00.000Z' }, 200, {
        'payment-response': receiptHeader,
      }),
    ]);
    const { call } = await connect({ env: { [ENV_KEYS.buyerKey]: key }, fetch });
    const result = await call('ping');

    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({ pong: true, sku: 'ping' });

    // The retry carried a real PAYMENT-SIGNATURE built by the x402 libraries.
    expect(calls).toHaveLength(2);
    const signature = calls[1]!.headers['PAYMENT-SIGNATURE'];
    expect(signature).toBeTypeOf('string');
    const decoded = JSON.parse(atob(signature!)) as {
      x402Version: number;
      payload: { authorization?: { to?: string; value?: string }; signature?: string };
    };
    expect(decoded.x402Version).toBe(2);
    expect(decoded.payload.authorization).toMatchObject({ to: PAY_TO, value: '1000' });

    // Settlement evidence rides back in the tool result.
    expect(result.content).toHaveLength(2);
    expect(result.content[1]!.text).toContain('x402 settlement receipt');
    expect(result.content[1]!.text).toContain(RECEIPT.transaction);
  });

  it('still returns the paid result when the receipt header will not decode', async () => {
    const key = generatePrivateKey();
    const { fetch } = scriptedFetch([
      json(pingChallenge(), 402),
      json({ pong: true }, 200, { 'payment-response': '!!not-base64!!' }),
    ]);
    const { call } = await connect({ env: { [ENV_KEYS.buyerKey]: key }, fetch });
    const result = await call('ping');
    expect(result.isError).toBeFalsy();
    expect(result.content).toHaveLength(1);
  });

  it('declines above the ceiling BEFORE any payment exists', async () => {
    const key = generatePrivateKey();
    const { fetch, calls } = scriptedFetch([json(pingChallenge(), 402)]);
    const { call } = await connect({
      env: { [ENV_KEYS.buyerKey]: key, [ENV_KEYS.maxPriceUsd]: '0.0001' },
      fetch,
    });
    const result = await call('ping');
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Declined before payment');
    expect(result.content[0]!.text).toContain('MIMIRAPI_MAX_PRICE_USD');
    expect(calls).toHaveLength(1); // the paid retry never happened
  });

  it('declines a wrong-network challenge — settler returns null, nothing is paid', async () => {
    const key = generatePrivateKey();
    const { fetch, calls } = scriptedFetch([
      json(pingChallenge({ network: 'eip155:84532' }), 402),
    ]);
    const { call } = await connect({ env: { [ENV_KEYS.buyerKey]: key }, fetch });
    const result = await call('ping');
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Payment was not completed');
    expect(calls).toHaveLength(1);
  });

  it('declines a wrong-asset challenge — settler returns null, nothing is paid', async () => {
    const key = generatePrivateKey();
    const { fetch, calls } = scriptedFetch([
      json(pingChallenge({ asset: '0x0000000000000000000000000000000000000001' }), 402),
    ]);
    const { call } = await connect({ env: { [ENV_KEYS.buyerKey]: key }, fetch });
    const result = await call('ping');
    expect(result.isError).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('explains itself when a paid tool is called with no buyer key', async () => {
    const { fetch, calls } = scriptedFetch([json(pingChallenge(), 402)]);
    const { call } = await connect({ env: {}, fetch });
    const result = await call('ping');
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(ENV_KEYS.buyerKey);
    expect(result.content[0]!.text).toContain('Nothing was paid');
    expect(calls).toHaveLength(1);
  });

  it('sanitizes settler failures through redaction (malformed challenge extra)', async () => {
    const key = generatePrivateKey();
    const { fetch } = scriptedFetch([json(pingChallenge({ extra: undefined }), 402)]);
    const { call } = await connect({ env: { [ENV_KEYS.buyerKey]: key }, fetch });
    const result = await call('ping');
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('x402 payment signing failed');
    expect(result.content[0]!.text).not.toContain(key);
  });
});

describe('request shaping', () => {
  it('sends GET inputs as query params, with routePrice verify mapped to "1"', async () => {
    const { fetch, calls } = scriptedFetch([json({ priceUsd: 4321.09 })]);
    const { call } = await connect({ env: {}, fetch });
    const result = await call('routePrice', { symbol: 'ETH', verify: true });
    expect(result.isError).toBeFalsy();
    expect(calls[0]!.method).toBe('GET');
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe('/v1/route/price');
    expect(url.searchParams.get('symbol')).toBe('ETH');
    expect(url.searchParams.get('verify')).toBe('1');
  });

  it('sends POST inputs as a JSON body', async () => {
    const { fetch, calls } = scriptedFetch([json({ svg: '<svg xmlns="x"></svg>' })]);
    const { call } = await connect({ env: {}, fetch });
    await call('chart', { values: [1, 3, 2], title: 'test' });
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.headers['content-type']).toBe('application/json');
    expect(JSON.parse(calls[0]!.body!)).toEqual({ values: [1, 3, 2], title: 'test' });
  });

  it('sends no query string when a tool takes no input', async () => {
    const { fetch, calls } = scriptedFetch([json({ ok: true })]);
    const { call } = await connect({ env: {} , fetch });
    await call('health');
    expect(calls[0]!.url).toBe('https://mimirapi.com/health');
  });

  it('honors a base URL override', async () => {
    const { fetch, calls } = scriptedFetch([json({ ok: true })]);
    const { call } = await connect({
      env: { [ENV_KEYS.baseUrl]: 'https://staging.example.com' },
      fetch,
    });
    await call('health');
    expect(calls[0]!.url).toBe('https://staging.example.com/health');
  });
});

describe('discovery-channel attribution (MCP-PAY1 kill-signal input)', () => {
  it('declares X-Discovery-Channel: mcp on a free call', async () => {
    const { fetch, calls } = scriptedFetch([json({ service: 'mimirapi', skus: [] })]);
    const { call } = await connect({ env: {}, fetch });
    await call('catalog');
    expect(calls[0]!.headers['x-discovery-channel']).toBe(DISCOVERY_CHANNEL);
    expect(DISCOVERY_CHANNEL).toBe('mcp');
  });

  it('declares X-Discovery-Channel: mcp on the SETTLED retry — the metered call', async () => {
    const key = generatePrivateKey();
    const { fetch, calls } = scriptedFetch([
      json(pingChallenge(), 402),
      json({ pong: true }, 200, { 'payment-response': btoa(JSON.stringify(RECEIPT)) }),
    ]);
    const { call } = await connect({ env: { [ENV_KEYS.buyerKey]: key }, fetch });
    const result = await call('ping');
    expect(result.isError).toBeFalsy();
    // The counter writes a meter row for the settled (second) request only.
    // Without this header that row records 'direct', which is exactly what all
    // 84 pre-fix rows recorded — and why the kill-signal was unfireable.
    expect(calls).toHaveLength(2);
    expect(calls[1]!.headers['x-discovery-channel']).toBe('mcp');
  });
});

describe('key hygiene', () => {
  it('never emits the buyer key in diagnostics, results, errors, or console output', async () => {
    const key = generatePrivateKey();
    const bareKey = key.slice(2);
    const logSpy = vi.spyOn(console, 'log');
    const errorSpy = vi.spyOn(console, 'error');
    const warnSpy = vi.spyOn(console, 'warn');

    const emitted: string[] = [];
    const receiptHeader = btoa(JSON.stringify(RECEIPT));

    // Startup diagnostics.
    const { fetch: paidFetch } = scriptedFetch([
      json(pingChallenge(), 402),
      json({ pong: true }, 200, { 'payment-response': receiptHeader }),
    ]);
    const paid = await connect({ env: { [ENV_KEYS.buyerKey]: key }, fetch: paidFetch });
    emitted.push(paid.built.diagnostics);
    expect(paid.built.diagnostics).toContain(`present (${key.length} chars`);

    // A successful paid call.
    const okResult = await paid.call('ping');
    for (const block of okResult.content) emitted.push(block.text);

    // A settler failure (the hairiest error path).
    const { fetch: failFetch } = scriptedFetch([json(pingChallenge({ extra: undefined }), 402)]);
    const failing = await connect({ env: { [ENV_KEYS.buyerKey]: key }, fetch: failFetch });
    const failResult = await failing.call('ping');
    for (const block of failResult.content) emitted.push(block.text);

    // A malformed-key startup failure.
    try {
      buildServer({ env: { [ENV_KEYS.buyerKey]: `${bareKey}zz` } });
    } catch (cause) {
      emitted.push((cause as Error).message);
    }

    for (const text of emitted) {
      expect(text).not.toContain(key);
      expect(text).not.toContain(bareKey);
    }
    expect(logSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

describe('diagnostics', () => {
  it('reports the keyless state and never claims a key exists', () => {
    const { diagnostics, tools, config } = buildServer({ env: {} });
    expect(diagnostics).toContain('13 tools (11 paid)');
    expect(diagnostics).toContain('ABSENT');
    expect(diagnostics).toContain('$0.25/call');
    expect(diagnostics).toContain(BASE_NETWORK);
    expect(tools).toHaveLength(13);
    expect(config.buyerKeyLength).toBe(0);
  });
});
