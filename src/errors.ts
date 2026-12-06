/**
 * Typed errors for the bridge — same pattern as the `mimirapi` client's own
 * error module: no raw `Error` throws, so callers can discriminate by class
 * and the platform's observability ratchet stays clean.
 */

/**
 * Thrown at startup for invalid configuration: an unparseable
 * `MIMIRAPI_MAX_PRICE_USD`, an unknown `MIMIRAPI_TOOL_ALLOWLIST` name, or an
 * unusable `MIMIR_BUYER_WALLET_KEY` (reported by length only — the key value
 * never appears in the message). Misconfiguration fails loudly at startup,
 * never silently at first payment.
 */
export class BridgeConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BridgeConfigError';
  }
}

/**
 * Thrown when signing an x402 payment fails after every policy pin passed.
 * The message is redaction-scrubbed before it is attached — it can never
 * carry key material.
 */
export class SettlementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SettlementError';
  }
}
