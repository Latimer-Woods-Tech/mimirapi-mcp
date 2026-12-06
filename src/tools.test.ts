import { describe, expect, it } from 'vitest';
import { DEFAULT_TOOLS, defaultToInput, selectTools, SMS_TOOL } from './tools.js';

describe('DEFAULT_TOOLS', () => {
  it('mirrors the n8n operation table exactly — 13 tools, sendSms absent', () => {
    expect(DEFAULT_TOOLS.map((tool) => tool.name)).toEqual([
      'catalog',
      'health',
      'ping',
      'chart',
      'ephemeralDb',
      'phoneIntel',
      'provenanceCert',
      'qr',
      'routePrice',
      'ogImage',
      'visualReview',
      'walletScreen',
      'x402Audit',
    ]);
    expect(DEFAULT_TOOLS.some((tool) => tool.name === SMS_TOOL.name)).toBe(false);
    expect(DEFAULT_TOOLS.some((tool) => tool.path === '/v1/sms')).toBe(false);
  });

  it('gives every tool a description and keeps paid prices under the default ceiling', () => {
    for (const tool of DEFAULT_TOOLS) {
      expect(tool.description.length).toBeGreaterThan(10);
      expect(tool.priceUsd).toBeLessThanOrEqual(0.25);
    }
  });

  it('marks exactly catalog and health as free', () => {
    const free = DEFAULT_TOOLS.filter((tool) => tool.priceUsd === 0).map((tool) => tool.name);
    expect(free.sort()).toEqual(['catalog', 'health']);
  });
});

describe('selectTools', () => {
  it('excludes sendSms by default', () => {
    const tools = selectTools({ enableSms: false, allowlist: null });
    expect(tools).toHaveLength(13);
    expect(tools.some((tool) => tool.name === 'sendSms')).toBe(false);
  });

  it('includes sendSms only under the explicit opt-in flag', () => {
    const tools = selectTools({ enableSms: true, allowlist: null });
    expect(tools).toHaveLength(14);
    expect(tools.some((tool) => tool.name === 'sendSms')).toBe(true);
  });

  it('filters by the allowlist', () => {
    const tools = selectTools({ enableSms: false, allowlist: ['ping', 'catalog'] });
    expect(tools.map((tool) => tool.name).sort()).toEqual(['catalog', 'ping']);
  });

  it('never lets the allowlist alone enable sendSms — the flag gates it', () => {
    const tools = selectTools({ enableSms: false, allowlist: ['sendSms', 'ping'] });
    expect(tools.map((tool) => tool.name)).toEqual(['ping']);
  });

  it('throws on an unknown allowlist name (typo protection, fail closed)', () => {
    expect(() => selectTools({ enableSms: false, allowlist: ['pingg'] })).toThrow(/unknown tool/);
  });
});

describe('input mapping', () => {
  it('defaultToInput strips undefined values', () => {
    expect(defaultToInput({ a: 1, b: undefined, c: 'x' })).toEqual({ a: 1, c: 'x' });
  });

  it('routePrice maps its verify boolean to the counter’s "1"/"0" strings', () => {
    const routePrice = DEFAULT_TOOLS.find((tool) => tool.name === 'routePrice')!;
    expect(routePrice.toInput!({ symbol: 'ETH', verify: true })).toEqual({
      symbol: 'ETH',
      verify: '1',
    });
    expect(routePrice.toInput!({ symbol: 'ETH', verify: false })).toEqual({
      symbol: 'ETH',
      verify: '0',
    });
    expect(routePrice.toInput!({ symbol: 'ETH', vs: undefined })).toEqual({ symbol: 'ETH' });
  });
});
