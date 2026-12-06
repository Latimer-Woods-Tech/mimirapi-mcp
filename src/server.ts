/**
 * The bridge server — wires the tool table to a `MimirApiClient` whose
 * `Settler` port holds the pinned signer, and exposes the result as an MCP
 * server (`@modelcontextprotocol/sdk`).
 *
 * Runs anywhere the MCP SDK runs; nothing here touches `process` or Node
 * built-ins — the env record and (optionally) `fetch` are injected, so tests
 * drive it in-process and the CLI shim drives it over stdio.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { decodePaymentResponseHeader } from '@x402/fetch';
import {
  MimirApiClient,
  MimirApiError,
  PaymentRequiredError,
  PriceCeilingError,
} from 'mimirapi';
import type { Settler } from 'mimirapi';
import { BASE_NETWORK, ENV_KEYS, parseConfig, USDC_ASSET } from './policy.js';
import type { BridgeConfig, EnvRecord } from './policy.js';
import { createPinnedSettler, redactSecret } from './settler.js';
import { defaultToInput, selectTools } from './tools.js';
import type { SkuTool } from './tools.js';

/** Bridge package version, mirrored into the MCP server identity. */
export const BRIDGE_VERSION = '0.1.1';

/**
 * The attribution this bridge declares on every call it makes, sent as
 * `X-Discovery-Channel` and recorded on the counter's meter row.
 *
 * Without it, bridge revenue is indistinguishable from every other settle and
 * the MCP-PAY1 kill-signal ("zero third-party settled calls by 2026-10-17 ⇒
 * freeze paid-MCP investment") cannot be computed, let alone fired.
 */
export const DISCOVERY_CHANNEL = 'mcp';

/** Options for {@link buildServer}. */
export interface BuildServerOptions {
  /** Environment record (the CLI passes `process.env`; tests pass literals). */
  env?: EnvRecord;
  /** `fetch` implementation override (tests inject a mock). Defaults to the global one. */
  fetch?: typeof globalThis.fetch;
  /** Settler override (tests inject). Defaults to the pinned settler over the env key. */
  settler?: Settler;
}

/** What {@link buildServer} returns. */
export interface BuiltBridge {
  /** The connected-ready MCP server. */
  server: McpServer;
  /** The parsed configuration the server runs under. */
  config: BridgeConfig;
  /** The tools actually exposed (post sms-gate, post allowlist). */
  tools: readonly SkuTool[];
  /**
   * One human-readable startup line for stderr. Reports the buyer key by
   * LENGTH only — the key value never appears in any output this bridge writes.
   */
  diagnostics: string;
}

/** One MCP text content block. */
interface TextBlock {
  type: 'text';
  text: string;
  [key: string]: unknown;
}

/** MCP tool result shape (structural, to stay independent of SDK internals). */
interface ToolResult {
  content: TextBlock[];
  isError?: boolean;
  [key: string]: unknown;
}

function textResult(text: string, isError = false): ToolResult {
  return isError ? { content: [{ type: 'text', text }], isError: true } : { content: [{ type: 'text', text }] };
}

/** Decodes a PAYMENT-RESPONSE header into a plain object, or `null` if it will not parse. */
function decodeReceipt(header: string): Record<string, unknown> | null {
  try {
    return decodePaymentResponseHeader(header) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function errorResult(cause: unknown, tool: SkuTool, hasBuyerKey: boolean, keyToRedact: string): ToolResult {
  if (cause instanceof PriceCeilingError) {
    return textResult(
      `Declined before payment: ${tool.name} quoted $${cause.quotedUsd}, above the $${cause.ceilingUsd} ` +
        `per-call ceiling. Raise ${ENV_KEYS.maxPriceUsd} deliberately if you mean to pay this.`,
      true,
    );
  }
  if (cause instanceof PaymentRequiredError) {
    if (!hasBuyerKey) {
      return textResult(
        `${tool.name} is a paid tool ($${tool.priceUsd}/call) and ${ENV_KEYS.buyerKey} is not set. ` +
          'Set it to a dedicated hot wallet holding USDC on Base to enable paid calls. Nothing was paid.',
        true,
      );
    }
    return textResult(`Payment was not completed for ${tool.name}: ${cause.message}`, true);
  }
  if (cause instanceof MimirApiError) {
    return textResult(
      `MimirAPI error for ${tool.name}: HTTP ${cause.status} (${cause.code}) — ${cause.message}`,
      true,
    );
  }
  const detail = cause instanceof Error ? cause.message : String(cause);
  return textResult(`${tool.name} failed: ${redactSecret(detail, keyToRedact)}`, true);
}

/**
 * Builds the MCP bridge server from an env record.
 *
 * Policy order per paid call (all before any signature exists):
 * 1. ceiling — the `mimirapi` client refuses a quote above `maxPriceUsd`;
 * 2. pins — the settler declines any challenge that is not x402 v2 /
 *    `exact` / Base mainnet (`eip155:8453`) / USDC;
 * 3. only then is an EIP-3009 authorization signed and the call retried.
 *
 * Without `MIMIR_BUYER_WALLET_KEY` the server still runs: free tools work and
 * paid tools return a clear error instead of a payment.
 *
 * @throws Error when configuration is invalid (bad ceiling, unknown allowlist
 *   name, malformed key) — misconfiguration fails loudly at startup, not
 *   silently at first payment.
 */
export function buildServer(options: BuildServerOptions = {}): BuiltBridge {
  const env = options.env ?? {};
  const config = parseConfig(env);
  const tools = selectTools(config);
  const buyerKey = env[ENV_KEYS.buyerKey]?.trim() ?? '';
  const settler =
    options.settler ??
    (buyerKey.length > 0
      ? createPinnedSettler({ privateKey: buyerKey, maxPriceUsd: config.maxPriceUsd })
      : undefined);
  const baseFetch = options.fetch ?? globalThis.fetch;

  const server = new McpServer({ name: 'mimirapi-mcp', version: BRIDGE_VERSION });

  for (const tool of tools) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.inputSchema },
      async (args: Record<string, unknown>): Promise<ToolResult> => {
        const input = (tool.toInput ?? defaultToInput)(args);
        // Per-call receipt capture: the injected fetch records the counter's
        // PAYMENT-RESPONSE header so settlement evidence rides back in the
        // tool result. Client + capture are per call, so concurrent calls
        // cannot cross wires.
        let receiptHeader: string | null = null;
        const capturingFetch: typeof globalThis.fetch = async (target, init) => {
          const response = await baseFetch(target, init);
          const header =
            response.headers.get('payment-response') ?? response.headers.get('x-payment-response');
          if (header !== null) receiptHeader = header;
          return response;
        };
        const client = new MimirApiClient({
          baseUrl: config.baseUrl,
          fetch: capturingFetch,
          maxPriceUsd: config.maxPriceUsd,
          discoveryChannel: DISCOVERY_CHANNEL,
          ...(settler ? { settle: settler } : {}),
        });
        try {
          const body = await client.call(tool.path, {
            method: tool.method,
            ...(Object.keys(input).length > 0 ? { input } : {}),
          });
          const blocks: TextBlock[] = [{ type: 'text', text: JSON.stringify(body, null, 2) }];
          if (receiptHeader !== null) {
            const receipt = decodeReceipt(receiptHeader);
            if (receipt !== null) {
              blocks.push({
                type: 'text',
                text: `x402 settlement receipt: ${JSON.stringify(receipt)}`,
              });
            }
          }
          return { content: blocks };
        } catch (cause) {
          return errorResult(cause, tool, buyerKey.length > 0, buyerKey);
        }
      },
    );
  }

  const paidCount = tools.filter((tool) => tool.priceUsd > 0).length;
  const diagnostics =
    `[mimirapi-mcp v${BRIDGE_VERSION}] ${tools.length} tools (${paidCount} paid) · ` +
    `counter ${config.baseUrl} · ceiling $${config.maxPriceUsd}/call · ` +
    `pins: x402 v2, ${BASE_NETWORK} (Base), USDC ${USDC_ASSET} · ` +
    `sms ${config.enableSms ? 'ENABLED' : 'off (default)'} · ` +
    `buyer key ${
      config.buyerKeyLength > 0
        ? `present (${config.buyerKeyLength} chars — value never printed)`
        : 'ABSENT (free tools only; paid tools will decline)'
    }`;

  return { server, config, tools, diagnostics };
}
