import { describe, expect, it } from 'vitest';
import { generatePrivateKey } from 'viem/accounts';
import type { X402Challenge } from 'mimirapi';
import { BASE_NETWORK, USDC_ASSET } from './policy.js';
import { createPinnedSettler, redactSecret } from './settler.js';

const PAY_TO = '0x40e5A6647803c2DD686049dcDC5F9c34817D7a7F';

/** A faithful (trimmed) copy of the live counter's `/v1/ping` 402 body. */
function pingChallenge(): X402Challenge {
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
      },
    ],
  };
}

function decodeHeader(header: string): {
  x402Version: number;
  accepted: { network?: string; scheme?: string };
  payload: { authorization?: Record<string, unknown>; signature?: string };
} {
  return JSON.parse(atob(header)) as never;
}

describe('createPinnedSettler', () => {
  const ctx = { url: 'https://mimirapi.com/v1/ping', method: 'GET' as const };

  it('signs a fully compliant challenge into a PAYMENT-SIGNATURE header value', async () => {
    const settle = createPinnedSettler({ privateKey: generatePrivateKey(), maxPriceUsd: 0.25 });
    const header = await settle(pingChallenge(), ctx);
    expect(header).toBeTypeOf('string');
    const decoded = decodeHeader(header as string);
    expect(decoded.x402Version).toBe(2);
    expect(decoded.accepted.network).toBe(BASE_NETWORK);
    expect(decoded.accepted.scheme).toBe('exact');
    expect(decoded.payload.authorization).toMatchObject({ to: PAY_TO, value: '1000' });
    expect(decoded.payload.signature).toMatch(/^0x[0-9a-f]+$/i);
  });

  it('accepts a key without the 0x prefix', async () => {
    const bare = generatePrivateKey().slice(2);
    const settle = createPinnedSettler({ privateKey: bare, maxPriceUsd: 0.25 });
    await expect(settle(pingChallenge(), ctx)).resolves.toBeTypeOf('string');
  });

  it('declines (null) a wrong-network challenge without paying', async () => {
    const settle = createPinnedSettler({ privateKey: generatePrivateKey(), maxPriceUsd: 0.25 });
    const challenge = pingChallenge();
    challenge.accepts![0]!.network = 'eip155:84532';
    await expect(settle(challenge, ctx)).resolves.toBeNull();
  });

  it('declines (null) a wrong-asset challenge without paying', async () => {
    const settle = createPinnedSettler({ privateKey: generatePrivateKey(), maxPriceUsd: 0.25 });
    const challenge = pingChallenge();
    challenge.accepts![0]!.asset = '0x0000000000000000000000000000000000000001';
    await expect(settle(challenge, ctx)).resolves.toBeNull();
  });

  it('declines (null) an over-ceiling challenge without paying', async () => {
    const settle = createPinnedSettler({ privateKey: generatePrivateKey(), maxPriceUsd: 0.0001 });
    await expect(settle(pingChallenge(), ctx)).resolves.toBeNull();
  });

  it('declines (null) a non-v2 challenge and an empty challenge', async () => {
    const settle = createPinnedSettler({ privateKey: generatePrivateKey(), maxPriceUsd: 0.25 });
    const v1 = pingChallenge();
    v1.x402Version = 1;
    await expect(settle(v1, ctx)).resolves.toBeNull();
    await expect(settle({}, ctx)).resolves.toBeNull();
  });

  it('rejects an unusable key at construction, reporting length only — never the value', () => {
    const bogus = 'super-secret-not-a-key';
    let thrown: Error | undefined;
    try {
      createPinnedSettler({ privateKey: bogus, maxPriceUsd: 0.25 });
    } catch (cause) {
      thrown = cause as Error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown!.message).toContain(`length ${bogus.length}`);
    expect(thrown!.message).not.toContain(bogus);
  });

  it('wraps signing failures in a sanitized error (pin-passing accept, malformed extra)', async () => {
    const key = generatePrivateKey();
    const settle = createPinnedSettler({ privateKey: key, maxPriceUsd: 0.25 });
    const challenge = pingChallenge();
    delete challenge.accepts![0]!.extra; // EIP-712 domain (name, version) now missing
    let thrown: Error | undefined;
    try {
      await settle(challenge, ctx);
    } catch (cause) {
      thrown = cause as Error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown!.message).toMatch(/^x402 payment signing failed:/);
    expect(thrown!.message).not.toContain(key);
    expect(thrown!.message).not.toContain(key.slice(2));
  });
});

describe('redactSecret', () => {
  it('redacts the secret with and without its 0x prefix', () => {
    const secret = '0xdeadbeefcafe';
    expect(redactSecret(`boom ${secret} boom`, secret)).not.toContain(secret);
    expect(redactSecret(`boom deadbeefcafe boom`, secret)).not.toContain('deadbeefcafe');
    expect(redactSecret(`boom ${secret}`, secret)).toContain('[redacted key, 14 chars]');
  });

  it('leaves messages alone for an empty secret', () => {
    expect(redactSecret('unchanged', '')).toBe('unchanged');
    expect(redactSecret('unchanged', '0x')).toBe('unchanged');
  });
});
