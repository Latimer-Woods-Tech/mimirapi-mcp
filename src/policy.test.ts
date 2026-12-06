import { describe, expect, it } from 'vitest';
import type { X402Accept } from 'mimirapi';
import {
  acceptPassesPins,
  BASE_NETWORK,
  compliantAccepts,
  ENV_KEYS,
  parseConfig,
  USDC_ASSET,
  X402_VERSION,
} from './policy.js';

const GOOD_ACCEPT: X402Accept = {
  scheme: 'exact',
  network: BASE_NETWORK,
  amount: '1000', // $0.001
  payTo: '0x40e5A6647803c2DD686049dcDC5F9c34817D7a7F',
  asset: USDC_ASSET,
  extra: { name: 'USD Coin', version: '2' },
};

describe('parseConfig', () => {
  it('applies defaults when the env is empty', () => {
    const config = parseConfig({});
    expect(config.baseUrl).toBe('https://mimirapi.com');
    expect(config.maxPriceUsd).toBe(0.25);
    expect(config.enableSms).toBe(false);
    expect(config.allowlist).toBeNull();
    expect(config.buyerKeyLength).toBe(0);
  });

  it('applies defaults when called with no arguments at all', () => {
    expect(parseConfig().maxPriceUsd).toBe(0.25);
  });

  it('reads the ceiling, sms flag, allowlist, base URL, and key length from env', () => {
    const config = parseConfig({
      [ENV_KEYS.maxPriceUsd]: '0.05',
      [ENV_KEYS.enableSms]: 'true',
      [ENV_KEYS.toolAllowlist]: ' ping , catalog ,',
      [ENV_KEYS.baseUrl]: 'https://staging.example.com',
      [ENV_KEYS.buyerKey]: '0xabc123',
    });
    expect(config.maxPriceUsd).toBe(0.05);
    expect(config.enableSms).toBe(true);
    expect(config.allowlist).toEqual(['ping', 'catalog']);
    expect(config.baseUrl).toBe('https://staging.example.com');
    expect(config.buyerKeyLength).toBe(8);
  });

  it('accepts the sms flag case-insensitively but only the word true', () => {
    expect(parseConfig({ [ENV_KEYS.enableSms]: 'TRUE' }).enableSms).toBe(true);
    expect(parseConfig({ [ENV_KEYS.enableSms]: '1' }).enableSms).toBe(false);
    expect(parseConfig({ [ENV_KEYS.enableSms]: 'yes' }).enableSms).toBe(false);
  });

  it('treats an empty or blank allowlist as no allowlist', () => {
    expect(parseConfig({ [ENV_KEYS.toolAllowlist]: '' }).allowlist).toBeNull();
    expect(parseConfig({ [ENV_KEYS.toolAllowlist]: '   ' }).allowlist).toBeNull();
  });

  it('fails closed on an unparseable ceiling instead of silently defaulting', () => {
    expect(() => parseConfig({ [ENV_KEYS.maxPriceUsd]: '0.25 USD' })).toThrow(/positive number/);
    expect(() => parseConfig({ [ENV_KEYS.maxPriceUsd]: '-1' })).toThrow(/positive number/);
    expect(() => parseConfig({ [ENV_KEYS.maxPriceUsd]: '0' })).toThrow(/positive number/);
    expect(() => parseConfig({ [ENV_KEYS.maxPriceUsd]: 'NaN' })).toThrow(/positive number/);
  });

  it('ignores a blank ceiling (defaults apply)', () => {
    expect(parseConfig({ [ENV_KEYS.maxPriceUsd]: '  ' }).maxPriceUsd).toBe(0.25);
  });
});

describe('acceptPassesPins', () => {
  const policy = { maxPriceUsd: 0.25 };

  it('passes the canonical MimirAPI accept', () => {
    expect(acceptPassesPins(GOOD_ACCEPT, policy)).toBe(true);
  });

  it('passes a lowercase asset address (case-insensitive compare)', () => {
    expect(acceptPassesPins({ ...GOOD_ACCEPT, asset: USDC_ASSET.toLowerCase() }, policy)).toBe(true);
  });

  it('fails a non-exact scheme', () => {
    expect(acceptPassesPins({ ...GOOD_ACCEPT, scheme: 'upto' }, policy)).toBe(false);
  });

  it('fails any network that is not Base mainnet', () => {
    expect(acceptPassesPins({ ...GOOD_ACCEPT, network: 'eip155:84532' }, policy)).toBe(false);
    expect(acceptPassesPins({ ...GOOD_ACCEPT, network: 'base' }, policy)).toBe(false);
    expect(acceptPassesPins({ ...GOOD_ACCEPT, network: 'solana:mainnet' }, policy)).toBe(false);
  });

  it('fails any asset that is not USDC on Base', () => {
    expect(
      acceptPassesPins(
        { ...GOOD_ACCEPT, asset: '0x0000000000000000000000000000000000000001' },
        policy,
      ),
    ).toBe(false);
    expect(acceptPassesPins({ ...GOOD_ACCEPT, asset: undefined }, policy)).toBe(false);
  });

  it('fails an unparseable amount — an unknown price is never payable', () => {
    expect(acceptPassesPins({ ...GOOD_ACCEPT, amount: 'free' }, policy)).toBe(false);
    expect(acceptPassesPins({ ...GOOD_ACCEPT, amount: '1e3' }, policy)).toBe(false);
    expect(acceptPassesPins({ ...GOOD_ACCEPT, amount: undefined }, policy)).toBe(false);
  });

  it('fails an amount above the ceiling and passes one at the ceiling', () => {
    expect(acceptPassesPins({ ...GOOD_ACCEPT, amount: '260000' }, policy)).toBe(false); // $0.26
    expect(acceptPassesPins({ ...GOOD_ACCEPT, amount: '250000' }, policy)).toBe(true); // $0.25
  });

  it('reads the v1 field name maxAmountRequired when amount is absent', () => {
    const v1Accept = { ...GOOD_ACCEPT, amount: undefined, maxAmountRequired: '1000' };
    expect(acceptPassesPins(v1Accept, policy)).toBe(true);
  });
});

describe('compliantAccepts', () => {
  const policy = { maxPriceUsd: 0.25 };

  it('declines any protocol version other than x402 v2', () => {
    expect(compliantAccepts({ x402Version: 1, accepts: [GOOD_ACCEPT] }, policy)).toEqual([]);
    expect(compliantAccepts({ accepts: [GOOD_ACCEPT] }, policy)).toEqual([]);
    expect(X402_VERSION).toBe(2);
  });

  it('keeps only accepts that pass every pin', () => {
    const challenge = {
      x402Version: 2,
      accepts: [{ ...GOOD_ACCEPT, network: 'eip155:1' }, GOOD_ACCEPT],
    };
    expect(compliantAccepts(challenge, policy)).toEqual([GOOD_ACCEPT]);
  });

  it('returns [] for a challenge with no accepts at all', () => {
    expect(compliantAccepts({ x402Version: 2 }, policy)).toEqual([]);
  });
});
