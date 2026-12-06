/**
 * Policy layer — every check here runs BEFORE a payment is created.
 *
 * The x402.org MCP guidance (and this repo's ADR
 * `docs/decisions/2026-08-17-mimir-mcp-payment-story.md`) is explicit: enforce
 * amount, network, scheme, and tool filters before payment creation, never
 * after. A challenge that fails any pin is declined — the signer never sees it.
 *
 * Everything in this module is pure and dependency-free (no Node built-ins),
 * so it is safe to reuse from any runtime.
 */

import { DEFAULT_BASE_URL, DEFAULT_MAX_PRICE_USD } from 'mimirapi';
import type { X402Accept, X402Challenge } from 'mimirapi';
import { BridgeConfigError } from './errors.js';

/** CAIP-2 id of the ONLY network this bridge will ever pay on — Base mainnet. */
export const BASE_NETWORK = 'eip155:8453';

/** Contract address of the ONLY asset this bridge will ever pay with — native USDC on Base. */
export const USDC_ASSET = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';

/** The x402 protocol version this bridge pays. Anything else is declined. */
export const X402_VERSION = 2;

/** Environment variable names the bridge reads. Single source for docs + code. */
export const ENV_KEYS = {
  /** Buyer's EVM private key (hex, `0x`-optional). Never logged, never echoed. */
  buyerKey: 'MIMIR_BUYER_WALLET_KEY',
  /** Per-call USD ceiling. Default {@link DEFAULT_MAX_PRICE_USD} ($0.25). */
  maxPriceUsd: 'MIMIRAPI_MAX_PRICE_USD',
  /** Exactly `true` opts the send-sms tool INTO the toolset. Off by default. */
  enableSms: 'MIMIRAPI_ENABLE_SMS',
  /** Optional comma-separated tool-name allowlist. */
  toolAllowlist: 'MIMIRAPI_TOOL_ALLOWLIST',
  /** Counter base URL override (testing / staging). Default `https://mimirapi.com`. */
  baseUrl: 'MIMIRAPI_BASE_URL',
} as const;

/** A read-only view of environment variables (`process.env`-shaped, injectable). */
export type EnvRecord = Readonly<Record<string, string | undefined>>;

/** Parsed, validated bridge configuration. Never carries the buyer key itself. */
export interface BridgeConfig {
  /** Counter base URL. */
  baseUrl: string;
  /** Hard per-call spend ceiling in USD. */
  maxPriceUsd: number;
  /** Whether the send-sms tool is opted in (explicit `MIMIRAPI_ENABLE_SMS=true`). */
  enableSms: boolean;
  /** Tool-name allowlist, or `null` when every default tool is exposed. */
  allowlist: readonly string[] | null;
  /** Length of the configured buyer key (0 = absent). The key value is never stored here. */
  buyerKeyLength: number;
}

/**
 * Parses bridge configuration from an env record.
 *
 * Fails closed: a present-but-unparseable `MIMIRAPI_MAX_PRICE_USD` throws
 * instead of silently falling back — a typo'd ceiling must never quietly
 * become a different ceiling.
 *
 * @throws BridgeConfigError when `MIMIRAPI_MAX_PRICE_USD` is set but not a positive number.
 */
export function parseConfig(env: EnvRecord = {}): BridgeConfig {
  const rawCeiling = env[ENV_KEYS.maxPriceUsd]?.trim();
  let maxPriceUsd = DEFAULT_MAX_PRICE_USD;
  if (rawCeiling !== undefined && rawCeiling !== '') {
    const parsed = Number(rawCeiling);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new BridgeConfigError(
        `${ENV_KEYS.maxPriceUsd} must be a positive number of USD (got ${JSON.stringify(rawCeiling)}).`,
      );
    }
    maxPriceUsd = parsed;
  }

  const rawAllowlist = env[ENV_KEYS.toolAllowlist]?.trim();
  const allowlist =
    rawAllowlist === undefined || rawAllowlist === ''
      ? null
      : rawAllowlist
          .split(',')
          .map((name) => name.trim())
          .filter((name) => name.length > 0);

  return {
    baseUrl: env[ENV_KEYS.baseUrl]?.trim() || DEFAULT_BASE_URL,
    maxPriceUsd,
    enableSms: env[ENV_KEYS.enableSms]?.trim().toLowerCase() === 'true',
    allowlist,
    buyerKeyLength: env[ENV_KEYS.buyerKey]?.trim().length ?? 0,
  };
}

/**
 * Whether one x402 `accepts` entry passes every policy pin:
 * `exact` scheme, Base mainnet, USDC asset (case-insensitive address compare),
 * and an integer minor-unit amount at or under the per-call ceiling.
 *
 * An unparseable amount FAILS the pin — an unknown price is never payable.
 */
export function acceptPassesPins(accept: X402Accept, policy: { maxPriceUsd: number }): boolean {
  if (accept.scheme !== 'exact') return false;
  if (accept.network !== BASE_NETWORK) return false;
  if (typeof accept.asset !== 'string' || accept.asset.toLowerCase() !== USDC_ASSET.toLowerCase()) {
    return false;
  }
  const rawAmount = accept.amount ?? accept.maxAmountRequired;
  if (typeof rawAmount !== 'string' || !/^\d+$/.test(rawAmount)) return false;
  return Number(rawAmount) / 1e6 <= policy.maxPriceUsd;
}

/**
 * The subset of a challenge's `accepts` that pass every pin.
 *
 * Returns `[]` (decline) when the challenge is not x402 v2 or when no accept
 * survives — the caller must treat an empty result as "do not pay".
 */
export function compliantAccepts(
  challenge: X402Challenge,
  policy: { maxPriceUsd: number },
): X402Accept[] {
  if (challenge.x402Version !== X402_VERSION) return [];
  return (challenge.accepts ?? []).filter((accept) => acceptPassesPins(accept, policy));
}
