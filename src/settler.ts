/**
 * The pinned settler — the only place a payment signature is ever created.
 *
 * Signature construction reuses the exact library path proven by this repo's
 * paid probes (`scripts/mimir/sku-sweep.mjs`, `horus-settle-proof.mjs`):
 * `@x402/evm`'s `ExactEvmScheme` registered on an `x402Client`, with the
 * resulting payload encoded by `x402HTTPClient.encodePaymentSignatureHeader`.
 * This module never invents its own EIP-3009 encoding.
 */

import { ExactEvmScheme } from '@x402/evm';
import { x402Client, x402HTTPClient } from '@x402/fetch';
import { privateKeyToAccount } from 'viem/accounts';
import type { Settler } from 'mimirapi';
import { BridgeConfigError, SettlementError } from './errors.js';
import { BASE_NETWORK, compliantAccepts } from './policy.js';

/**
 * Replaces every occurrence of a secret (with or without its `0x` prefix)
 * in a message with a length-only placeholder. Belt-and-braces: no library on
 * this path is known to echo key material, but an error message that *could*
 * is an error message that eventually *will*.
 */
export function redactSecret(message: string, secret: string): string {
  const bare = secret.startsWith('0x') ? secret.slice(2) : secret;
  if (bare.length === 0) return message;
  return message
    .split(`0x${bare}`)
    .join(`[redacted key, ${bare.length + 2} chars]`)
    .split(bare)
    .join(`[redacted key, ${bare.length} chars]`);
}

/** Options for {@link createPinnedSettler}. */
export interface PinnedSettlerOptions {
  /** Buyer's EVM private key, hex, `0x` prefix optional. Never logged or echoed. */
  privateKey: string;
  /** Per-call USD ceiling; an accept quoting more fails its pin. */
  maxPriceUsd: number;
}

/**
 * Builds a `mimirapi` {@link Settler} that signs x402 v2 challenges with the
 * buyer's own key — after, and only after, every policy pin passes.
 *
 * Order of operations per challenge:
 * 1. {@link compliantAccepts} filters to accepts that are `exact` / Base
 *    mainnet / USDC / within the ceiling. None left → returns `null`
 *    (decline; the client then throws instead of paying).
 * 2. The compliant accepts (and only those) are handed to the x402 client,
 *    which signs an EIP-3009 USDC authorization locally.
 * 3. The encoded `PAYMENT-SIGNATURE` header value is returned.
 *
 * @throws BridgeConfigError immediately (not per-call) when the key is not a
 *   usable EVM private key. The message reports only the key's LENGTH, never
 *   its value.
 */
export function createPinnedSettler(options: PinnedSettlerOptions): Settler {
  const raw = options.privateKey.trim();
  const hex = raw.startsWith('0x') ? raw : `0x${raw}`;
  let account: ReturnType<typeof privateKeyToAccount>;
  try {
    account = privateKeyToAccount(hex as `0x${string}`);
  } catch {
    throw new BridgeConfigError(
      `MIMIR_BUYER_WALLET_KEY is not a usable EVM private key (length ${raw.length}). ` +
        'Expected 32 bytes of hex (64 hex chars, 0x prefix optional). The value itself is never printed.',
    );
  }
  const client = new x402Client().register(BASE_NETWORK, new ExactEvmScheme(account));
  const http = new x402HTTPClient(client);

  return async (challenge) => {
    const accepts = compliantAccepts(challenge, options);
    if (accepts.length === 0) return null;
    try {
      const payload = await client.createPaymentPayload({
        ...challenge,
        accepts,
      } as Parameters<typeof client.createPaymentPayload>[0]);
      const headers = http.encodePaymentSignatureHeader(payload);
      return headers['PAYMENT-SIGNATURE'] ?? null;
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new SettlementError(`x402 payment signing failed: ${redactSecret(detail, hex)}`);
    }
  };
}
