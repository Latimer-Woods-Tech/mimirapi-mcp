#!/usr/bin/env node
/**
 * The stdio bin shim (`npx mimirapi-mcp`). Everything real lives in
 * {@link buildServer}; this file only reads `process.env`, prints one
 * diagnostics line to STDERR (stdout belongs to the MCP protocol), and
 * connects the stdio transport. Excluded from unit coverage; exercised
 * end-to-end by the banked paid proof over raw JSON-RPC.
 */

import process from 'node:process';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { buildServer } from './server.js';

async function main(): Promise<void> {
  const { server, diagnostics } = buildServer({ env: process.env });
  process.stderr.write(`${diagnostics}\n`);
  await server.connect(new StdioServerTransport());
}

main().catch((cause: unknown) => {
  const message = cause instanceof Error ? cause.message : String(cause);
  process.stderr.write(`[mimirapi-mcp] fatal: ${message}\n`);
  process.exit(1);
});
