/**
 * The tool table — mirrors the MimirAPI n8n node's operation table
 * (`packages/n8n-nodes-mimirapi`), which mirrors `mimirapi.com/v1/catalog`.
 *
 * `send-sms` is deliberately NOT in the default set: it moves real carrier
 * cash per call and is TCPA/10DLC-regulated, which makes it an abuse magnet
 * through a broad automation surface (Tier-2 ruling,
 * `docs/handoffs/2026-07-22-mimir-telephony-mcp-close.md`, extended to this
 * surface by ADR `2026-08-17-mimir-mcp-payment-story.md`). It is opted in only
 * by an explicit `MIMIRAPI_ENABLE_SMS=true`.
 */

import { z } from 'zod';
import { BridgeConfigError } from './errors.js';
import type { BridgeConfig } from './policy.js';

/** One bridge tool: an MCP tool name bound to a MimirAPI route. */
export interface SkuTool {
  /** MCP tool name (matches the n8n operation value). */
  name: string;
  /** Counter route the tool calls. */
  path: string;
  /** HTTP method (the catalog does not publish methods; the gateway route table does). */
  method: 'GET' | 'POST';
  /** Advertised price per call in USD (`0` = free, never metered). */
  priceUsd: number;
  /** Human description shown to the MCP host. */
  description: string;
  /** Zod raw shape for the tool's input schema. */
  inputSchema: z.ZodRawShape;
  /** Optional mapping from validated MCP arguments to the HTTP input record. */
  toInput?: (args: Record<string, unknown>) => Record<string, unknown>;
}

/** Drops `undefined` values so optional args never reach the query string/body. */
function definedOnly(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
}

/**
 * The default toolset — the n8n node's 13 operations, verbatim:
 * catalog, health, ping, chart, ephemeralDb, phoneIntel, provenanceCert, qr,
 * routePrice, ogImage, visualReview, walletScreen, x402Audit.
 */
export const DEFAULT_TOOLS: readonly SkuTool[] = [
  {
    name: 'catalog',
    path: '/v1/catalog',
    method: 'GET',
    priceUsd: 0,
    description:
      'Every live MimirAPI SKU with its price and input/output schema. Free, never metered.',
    inputSchema: {},
  },
  {
    name: 'health',
    path: '/health',
    method: 'GET',
    priceUsd: 0,
    description: 'MimirAPI counter liveness and SKU counts. Free, never metered.',
    inputSchema: {},
  },
  {
    name: 'ping',
    path: '/v1/ping',
    method: 'GET',
    priceUsd: 0.001,
    description:
      'Paid liveness probe — the cheapest proof your x402 payment wiring works ($0.001/call).',
    inputSchema: {},
  },
  {
    name: 'chart',
    path: '/v1/chart',
    method: 'POST',
    priceUsd: 0.01,
    description:
      'A numeric series rendered as a deterministic 800x400 line or bar chart SVG ($0.01/call).',
    inputSchema: {
      values: z.array(z.number()).min(1).max(100).describe('Numeric series to plot (1-100 points)'),
      type: z.enum(['line', 'bar']).optional().describe('Rendering style (default line)'),
      labels: z
        .array(z.string().max(24))
        .optional()
        .describe('Optional labels, one per value (each up to 24 chars)'),
      title: z.string().max(80).optional().describe('Optional chart title (up to 80 chars)'),
    },
  },
  {
    name: 'ephemeralDb',
    path: '/v1/db',
    method: 'POST',
    priceUsd: 0.25,
    description:
      'A real Postgres database with a TTL — connection string returned, teardown automatic ($0.25/call).',
    inputSchema: {
      ttlHours: z
        .number()
        .int()
        .min(1)
        .max(168)
        .optional()
        .describe('Hours until automatic teardown, 1-168 (default 24)'),
    },
  },
  {
    name: 'phoneIntel',
    path: '/v1/phone/intel',
    method: 'GET',
    priceUsd: 0.03,
    description:
      'Validity, country, carrier, and line type (mobile / landline / voip) for any number ($0.03/call).',
    inputSchema: {
      number: z.string().describe('Phone number in E.164 (+14155552671) or loosely formatted'),
    },
  },
  {
    name: 'provenanceCert',
    path: '/v1/provenance/certificate',
    method: 'POST',
    priceUsd: 0.25,
    description:
      'Chain-of-custody license certificate: content hash bound to subject and license terms under an HMAC signature ($0.25/call).',
    inputSchema: {
      contentHash: z.string().describe('SHA-256 hex of the asset being licensed'),
      subject: z.string().describe('Who or what the certificate is issued to'),
      license: z.string().describe('License terms the certificate binds to the asset'),
    },
  },
  {
    name: 'qr',
    path: '/v1/qr',
    method: 'GET',
    priceUsd: 0.002,
    description: 'Crisp deterministic QR SVG from any text or URL ($0.002/call).',
    inputSchema: {
      data: z.string().max(1000).describe('Text or URL to encode (up to 1000 chars)'),
      ecl: z
        .enum(['L', 'M', 'Q', 'H'])
        .optional()
        .describe('Error-correction level: L 7%, M 15%, Q 25%, H 30% recovery (default M)'),
    },
  },
  {
    name: 'routePrice',
    path: '/v1/route/price',
    method: 'GET',
    priceUsd: 0.03,
    description:
      'Temporarily unavailable (answers 503, not charged); back after a fresh paid-sweep PASS. Crypto/token spot price routed to the best x402 provider, normalized ($0.03/call).',
    inputSchema: {
      symbol: z.string().describe('Asset symbol or name (BTC, ETH, WIF, bitcoin)'),
      vs: z.string().optional().describe('Currency the price is quoted in (default USD)'),
      verify: z
        .boolean()
        .optional()
        .describe('Cross-validate the price against a second independent source'),
    },
    toInput: (args) => {
      const input = definedOnly(args);
      if (typeof input['verify'] === 'boolean') input['verify'] = input['verify'] ? '1' : '0';
      return input;
    },
  },
  {
    name: 'ogImage',
    path: '/v1/og-image',
    method: 'GET',
    priceUsd: 0.01,
    description:
      'Deterministic 1200x630 Open Graph SVG from a title and optional subtitle ($0.01/call).',
    inputSchema: {
      title: z.string().max(120).describe('Title text on the card (up to 120 chars)'),
      subtitle: z.string().max(200).optional().describe('Optional subtitle text (up to 200 chars)'),
      theme: z.enum(['dark', 'light']).optional().describe('Color theme (default dark)'),
    },
  },
  {
    name: 'visualReview',
    path: '/v1/visual-review',
    method: 'POST',
    priceUsd: 0.01,
    description:
      'Full-page screenshot from a real browser plus an axe-core accessibility audit ($0.01/call).',
    inputSchema: {
      url: z.string().describe('Public https URL to render and audit'),
    },
  },
  {
    name: 'walletScreen',
    path: '/v1/wallet/screen',
    method: 'GET',
    priceUsd: 0.05,
    description:
      'Deterministic read of the public Chainalysis sanctions oracle for an EVM address ($0.05/call).',
    inputSchema: {
      address: z.string().describe('0x-prefixed 40-hex-char EVM address to screen'),
    },
  },
  {
    name: 'x402Audit',
    path: '/v1/x402-audit',
    method: 'POST',
    priceUsd: 0.25,
    description:
      'Weigh any x402 counter: 402 coherence, discovery metadata validity, and index listing ($0.25/call).',
    inputSchema: {
      url: z.string().describe('HTTPS URL of the x402 resource to weigh'),
    },
  },
];

/**
 * The send-sms tool — NEVER in {@link DEFAULT_TOOLS}. Delivers a real SMS
 * (carrier cash, TCPA/10DLC exposure); opted in only via `MIMIRAPI_ENABLE_SMS=true`.
 */
export const SMS_TOOL: SkuTool = {
  name: 'sendSms',
  path: '/v1/sms',
  method: 'POST',
  priceUsd: 0.05,
  description:
    'Send a real SMS to an E.164 number ($0.05/call). Opt-in tool: present only because ' +
    'MIMIRAPI_ENABLE_SMS=true was set. You are responsible for consent (TCPA/10DLC).',
  inputSchema: {
    to: z.string().describe('Recipient in E.164 (+14155552671)'),
    text: z.string().describe('Message body'),
  },
};

/**
 * Resolves the exposed toolset for a config: default 13 tools, plus sendSms
 * only under the explicit opt-in flag, filtered by the optional allowlist.
 *
 * Fails closed on a bad allowlist: an unknown name throws (it is almost
 * certainly a typo, and a typo must not silently change the exposed surface).
 * The allowlist can never ADD sendSms — the opt-in flag alone gates it.
 *
 * @throws BridgeConfigError when the allowlist names a tool that does not exist.
 */
export function selectTools(
  config: Pick<BridgeConfig, 'enableSms' | 'allowlist'>,
): readonly SkuTool[] {
  const pool = config.enableSms ? [...DEFAULT_TOOLS, SMS_TOOL] : [...DEFAULT_TOOLS];
  if (config.allowlist === null) return pool;
  const known = new Set([...DEFAULT_TOOLS, SMS_TOOL].map((tool) => tool.name));
  for (const name of config.allowlist) {
    if (!known.has(name)) {
      throw new BridgeConfigError(
        `MIMIRAPI_TOOL_ALLOWLIST names unknown tool ${JSON.stringify(name)}. ` +
          `Valid names: ${[...known].join(', ')}.`,
      );
    }
  }
  const allowed = new Set(config.allowlist);
  return pool.filter((tool) => allowed.has(tool.name));
}

/** The default `args → HTTP input` mapping shared by tools without a custom one. */
export function defaultToInput(args: Record<string, unknown>): Record<string, unknown> {
  return definedOnly(args);
}
