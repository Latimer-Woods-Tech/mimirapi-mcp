/**
 * mimirapi-mcp — local BYO-wallet MCP stdio bridge to MimirAPI's paid shelf.
 *
 * The buyer runs this on their own machine with their own wallet key; it plugs
 * a pinned EIP-3009 signer into the zero-dependency `mimirapi` client's
 * `Settler` port and exposes the shelf as MCP tools. Policy (network, asset,
 * protocol version, per-call ceiling, tool gating) is enforced BEFORE any
 * payment is created. See the ADR:
 * `docs/decisions/2026-08-17-mimir-mcp-payment-story.md` (ruling MCP-PAY1).
 *
 * This is a Node-target CLI package (like this repo's `scripts/`), not a
 * Cloudflare Worker. Exported modules still avoid Node built-ins so they can
 * be reused anywhere; only the un-exported `cli` bin entry touches `process`.
 *
 * @packageDocumentation
 */

export { BridgeConfigError, SettlementError } from './errors.js';
export {
  acceptPassesPins,
  BASE_NETWORK,
  compliantAccepts,
  ENV_KEYS,
  parseConfig,
  USDC_ASSET,
  X402_VERSION,
} from './policy.js';
export type { BridgeConfig, EnvRecord } from './policy.js';
export { createPinnedSettler, redactSecret } from './settler.js';
export type { PinnedSettlerOptions } from './settler.js';
export { DEFAULT_TOOLS, defaultToInput, selectTools, SMS_TOOL } from './tools.js';
export type { SkuTool } from './tools.js';
export { BRIDGE_VERSION, buildServer, DISCOVERY_CHANNEL } from './server.js';
export type { BuildServerOptions, BuiltBridge } from './server.js';
