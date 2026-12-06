import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { DEFAULT_MAX_PRICE_USD, type X402Accept } from 'mimirapi';
import { BridgeConfigError } from './errors.js';
import {
  acceptPassesPins,
  BASE_NETWORK,
  compliantAccepts,
  ENV_KEYS,
  parseConfig,
  USDC_ASSET,
  X402_VERSION,
} from './policy.js';

/**
 * Security / money-path property suite for the pre-payment policy layer
 * (assembly line — Optimize / 4c).
 *
 * Example-based cases in `policy.test.ts` pin specific challenges; these check
 * the *invariants* that must hold for EVERY challenge a hostile or buggy
 * counter can put in front of the signer. `policy.ts` is the last gate before
 * a key signs money away — the x402 ADR is explicit that amount, network,
 * scheme, and asset are enforced BEFORE payment creation, never after. If any
 * of these invariants broke, the bridge could pay on the wrong chain, in the
 * wrong asset, above its per-call ceiling, or on an unparseable price — every
 * one of which is real USDC leaving a buyer's wallet. fast-check shrinks any
 * violating input to a minimal counterexample.
 */

// x402 emits prices as integer minor-unit strings (6-dp USDC). Up to 1000 USDC.
const minorUnitsStr = fc.integer({ min: 0, max: 1_000_000_000 }).map(String);

// Amounts that are NOT integer minor-unit strings: an unknown price is never
// payable, so acceptPassesPins must reject every one of these.
const nonNumericAmount = fc.oneof(
  fc.constant(undefined),
  fc.constantFrom('', 'lots', '1.5', '-10', '0x10', ' 10', '10 ', '1e6', 'NaN', '+7'),
  fc.string().filter((s) => !/^\d+$/.test(s)),
);

// The USDC address in mixed casing — the asset pin compares case-insensitively,
// so every casing of the real address must be treated as USDC.
const usdcCased = fc.constantFrom(USDC_ASSET, USDC_ASSET.toLowerCase(), USDC_ASSET.toUpperCase());

// A per-call ceiling: strictly positive, finite, non-NaN (what parseConfig
// guarantees downstream callers of these functions).
const ceilingArb = fc.double({ min: 0.000001, max: 10_000, noNaN: true, noDefaultInfinity: true });

// A fully arbitrary accept: each field independently valid-or-invalid and each
// key independently present-or-absent, so the pass/fail boundary of every pin
// gets exercised together.
const acceptArb: fc.Arbitrary<X402Accept> = fc.record(
  {
    scheme: fc.oneof(fc.constant('exact'), fc.constant('upto'), fc.string()),
    network: fc.oneof(fc.constant(BASE_NETWORK), fc.constant('eip155:1'), fc.string()),
    asset: fc.oneof(usdcCased, fc.constant('0xdeadbeef'), fc.string()),
    amount: fc.oneof(minorUnitsStr, nonNumericAmount),
    maxAmountRequired: fc.oneof(minorUnitsStr, nonNumericAmount),
  },
  { requiredKeys: [] },
);

const HUGE_CEILING = Number.MAX_SAFE_INTEGER;

describe('acceptPassesPins — soundness (nothing passes without every pin holding)', () => {
  it('a passing accept always has exact scheme, Base network, USDC asset, and an in-ceiling integer price', () => {
    fc.assert(
      fc.property(acceptArb, ceilingArb, (accept, maxPriceUsd) => {
        if (!acceptPassesPins(accept, { maxPriceUsd })) return;
        // If it passed, EVERY pin must independently hold.
        expect(accept.scheme).toBe('exact');
        expect(accept.network).toBe(BASE_NETWORK);
        expect(String(accept.asset).toLowerCase()).toBe(USDC_ASSET.toLowerCase());
        const raw = accept.amount ?? accept.maxAmountRequired;
        expect(/^\d+$/.test(String(raw))).toBe(true);
        expect(Number(raw) / 1e6).toBeLessThanOrEqual(maxPriceUsd);
      }),
      { numRuns: 400 },
    );
  });
});

describe('acceptPassesPins — pin necessity (a single wrong dimension always declines)', () => {
  it('declines a non-exact scheme regardless of price and ceiling', () => {
    fc.assert(
      fc.property(
        minorUnitsStr,
        fc.string().filter((s) => s !== 'exact'),
        (amount, scheme) => {
          const accept: X402Accept = { scheme, network: BASE_NETWORK, asset: USDC_ASSET, amount };
          return acceptPassesPins(accept, { maxPriceUsd: HUGE_CEILING }) === false;
        },
      ),
    );
  });

  it('declines a non-Base network regardless of price and ceiling', () => {
    fc.assert(
      fc.property(
        minorUnitsStr,
        fc.string().filter((s) => s !== BASE_NETWORK),
        (amount, network) => {
          const accept: X402Accept = { scheme: 'exact', network, asset: USDC_ASSET, amount };
          return acceptPassesPins(accept, { maxPriceUsd: HUGE_CEILING }) === false;
        },
      ),
    );
  });

  it('declines a non-USDC asset regardless of price and ceiling', () => {
    fc.assert(
      fc.property(
        minorUnitsStr,
        fc.string().filter((s) => s.toLowerCase() !== USDC_ASSET.toLowerCase()),
        (amount, asset) => {
          const accept: X402Accept = { scheme: 'exact', network: BASE_NETWORK, asset, amount };
          return acceptPassesPins(accept, { maxPriceUsd: HUGE_CEILING }) === false;
        },
      ),
    );
  });

  it('accepts every casing of the real USDC address identically', () => {
    fc.assert(
      fc.property(minorUnitsStr, ceilingArb, usdcCased, (amount, maxPriceUsd, asset) => {
        const withCanonical: X402Accept = { scheme: 'exact', network: BASE_NETWORK, asset: USDC_ASSET, amount };
        const withCased: X402Accept = { scheme: 'exact', network: BASE_NETWORK, asset, amount };
        return (
          acceptPassesPins(withCased, { maxPriceUsd }) === acceptPassesPins(withCanonical, { maxPriceUsd })
        );
      }),
    );
  });
});

describe('acceptPassesPins — an unparseable price is never payable', () => {
  it('declines when neither amount nor maxAmountRequired is an integer minor-unit string', () => {
    fc.assert(
      fc.property(nonNumericAmount, nonNumericAmount, (amount, maxAmountRequired) => {
        const accept: X402Accept = { scheme: 'exact', network: BASE_NETWORK, asset: USDC_ASSET };
        if (amount !== undefined) accept.amount = amount;
        if (maxAmountRequired !== undefined) accept.maxAmountRequired = maxAmountRequired;
        return acceptPassesPins(accept, { maxPriceUsd: HUGE_CEILING }) === false;
      }),
    );
  });
});

describe('acceptPassesPins — ceiling monotonicity', () => {
  it('raising the ceiling never revokes a price that already passed', () => {
    fc.assert(
      fc.property(
        acceptArb,
        ceilingArb,
        fc.double({ min: 0, max: 1e9, noNaN: true, noDefaultInfinity: true }),
        (accept, maxPriceUsd, delta) => {
          if (!acceptPassesPins(accept, { maxPriceUsd })) return;
          return acceptPassesPins(accept, { maxPriceUsd: maxPriceUsd + delta }) === true;
        },
      ),
    );
  });
});

describe('compliantAccepts — sound subset + version gate', () => {
  it('a non-v2 challenge always declines (empty), a v2 challenge is exactly the filter over the pins', () => {
    const versionArb = fc.oneof(fc.constant(X402_VERSION), fc.constant(1), fc.constant(0), fc.integer());
    fc.assert(
      fc.property(fc.array(acceptArb, { maxLength: 8 }), ceilingArb, versionArb, (accepts, maxPriceUsd, x402Version) => {
        const out = compliantAccepts({ x402Version, accepts }, { maxPriceUsd });
        if (x402Version !== X402_VERSION) {
          expect(out).toEqual([]);
          return;
        }
        // Every survivor individually passes the pins…
        expect(out.every((a) => acceptPassesPins(a, { maxPriceUsd }))).toBe(true);
        // …the result is exactly the order-preserving filtered subset…
        expect(out).toEqual(accepts.filter((a) => acceptPassesPins(a, { maxPriceUsd })));
        // …and it never invents an accept the challenge did not offer.
        expect(out.length).toBeLessThanOrEqual(accepts.length);
        for (const a of out) expect(accepts).toContain(a);
      }),
      { numRuns: 300 },
    );
  });

  it('a v2 challenge with no accepts array declines to empty', () => {
    fc.assert(
      fc.property(ceilingArb, (maxPriceUsd) => {
        return compliantAccepts({ x402Version: X402_VERSION }, { maxPriceUsd }).length === 0;
      }),
    );
  });
});

describe('parseConfig — the buyer key value never escapes, only its length', () => {
  const buyerKeyArb = fc.hexaString({ minLength: 32, maxLength: 64 }).map((h) => `0x${h}`);

  it('records only the trimmed key length and stores the raw key nowhere in the config', () => {
    fc.assert(
      fc.property(buyerKeyArb, (rawKey) => {
        // Pad with surrounding whitespace to also exercise the trim.
        const cfg = parseConfig({ [ENV_KEYS.buyerKey]: `  ${rawKey}  ` });
        expect(cfg.buyerKeyLength).toBe(rawKey.length);
        // The key value must not appear in ANY serialized field of the config.
        expect(JSON.stringify(cfg)).not.toContain(rawKey);
        for (const value of Object.values(cfg)) expect(value).not.toBe(rawKey);
      }),
    );
  });
});

describe('parseConfig — ceiling round-trips or fails closed, never silently drifts', () => {
  it('a positive finite ceiling string round-trips to its numeric value', () => {
    // Integers-over-1e6 keeps the decimal string free of exponent notation.
    const ceilingValueArb = fc.integer({ min: 1, max: 100_000_000 }).map((n) => n / 1e6);
    fc.assert(
      fc.property(ceilingValueArb, (value) => {
        const cfg = parseConfig({ [ENV_KEYS.maxPriceUsd]: String(value) });
        return cfg.maxPriceUsd === value;
      }),
    );
  });

  it('an absent or blank ceiling falls back to the default, never throws', () => {
    fc.assert(
      fc.property(fc.stringOf(fc.constantFrom(' ', '\t', '\n'), { maxLength: 6 }), (blank) => {
        const cfg = parseConfig({ [ENV_KEYS.maxPriceUsd]: blank });
        return cfg.maxPriceUsd === DEFAULT_MAX_PRICE_USD;
      }),
    );
  });

  it('a present-but-non-positive or non-finite ceiling throws BridgeConfigError (fail closed)', () => {
    const badCeiling = fc.oneof(
      fc.constantFrom('0', '-1', '-0.5', 'abc', 'NaN', 'Infinity', '-Infinity', '1e999'),
      fc
        .string()
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && (!Number.isFinite(Number(s)) || Number(s) <= 0)),
    );
    fc.assert(
      fc.property(badCeiling, (raw) => {
        expect(() => parseConfig({ [ENV_KEYS.maxPriceUsd]: raw })).toThrow(BridgeConfigError);
      }),
    );
  });
});
