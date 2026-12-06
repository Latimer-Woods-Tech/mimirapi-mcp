# Changelog

All notable changes to `mimirapi-mcp` are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); this package uses
[semantic versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.1] — 2026-08-19

### Added

- Every call the bridge makes now declares `X-Discovery-Channel: mcp`
  (exported as `DISCOVERY_CHANNEL`), so the counter meters bridge settles as
  `discovery_channel='mcp'` instead of `'direct'`. Without it, bridge traffic
  was indistinguishable from all other traffic in the meter and the MCP-PAY1
  kill-signal — "zero third-party settled calls by 2026-10-17 ⇒ freeze
  paid-MCP investment" — could not be computed or fired. Requires the counter
  to accept `mcp` (shipped with this release) and `mimirapi` ≥ 0.1.2.

## [0.1.0] — 2026-08-18

Initial release — ADR `2026-08-17-mimir-mcp-payment-story.md` (ruling MCP-PAY1).

### Added

- Stdio MCP server (`npx mimirapi-mcp`) exposing the MimirAPI shelf as MCP
  tools: the n8n node's 13 operations (catalog, health, ping, chart,
  ephemeralDb, phoneIntel, provenanceCert, qr, routePrice, ogImage,
  visualReview, walletScreen, x402Audit).
- `createPinnedSettler` — a policy-pinned `Settler` for the `mimirapi` client:
  x402 v2 / `exact` / Base mainnet (`eip155:8453`) / USDC only, per-call USD
  ceiling, all enforced **before** any EIP-3009 authorization is signed
  (signing via `@x402/evm` + `viem`; no home-grown encoding).
- Policy env surface: `MIMIR_BUYER_WALLET_KEY` (never logged; reported by
  length only), `MIMIRAPI_MAX_PRICE_USD` (default $0.25, fails closed on an
  unparseable value), `MIMIRAPI_TOOL_ALLOWLIST` (fails closed on unknown
  names), `MIMIRAPI_BASE_URL`.
- `sendSms` excluded from the default toolset; opt-in only via
  `MIMIRAPI_ENABLE_SMS=true` (extends the 2026-07-22 send-sms gating ruling).
- Settlement receipts: the counter's `PAYMENT-RESPONSE` header is decoded and
  returned as a second content block on paid results.
