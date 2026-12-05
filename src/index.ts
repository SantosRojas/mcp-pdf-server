#!/usr/bin/env node
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createPdfMcpServer } from './server.js';
import { startHttpTransport } from './transports/http.js';
import { config } from './config.js';

async function main(): Promise<void> {
  if (config.transport === 'http') {
    await startHttpTransport();
    return;
  }
  if (config.transport !== 'stdio') throw new Error(`PDF_MCP_TRANSPORT no soportado: ${config.transport}. Usa stdio o http.`);
  // serveStdio pins each connection to its own era, so 2025-era clients keep the
  // initialize handshake while 2026-07-28 clients use server/discover.
  serveStdio(() => createPdfMcpServer());
  console.error('mcp-pdf-server listo por stdio. Los logs se envían a stderr.');
}

main().catch((error: unknown) => {
  console.error('[mcp-pdf-server] Fatal:', error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});
