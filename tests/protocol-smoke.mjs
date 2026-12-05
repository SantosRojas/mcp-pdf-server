import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function main() {
  const client = new Client(
    { name: 'mcp-pdf-protocol-smoke', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } }
  );
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(root, 'dist', 'index.js')],
    cwd: root,
    stderr: 'pipe'
  });

  try {
    await client.connect(transport);
    assert.equal(client.getNegotiatedProtocolVersion(), '2026-07-28', 'el servidor debe negociar 2026-07-28');

    const tools = await client.listTools();
    assert.ok(tools.tools.some((tool) => tool.name === 'generate_pdf'), 'generate_pdf debe estar disponible');

    const info = await client.callTool({ name: 'get_pdf_server_info', arguments: {} });
    assert.equal(info.content?.[0]?.type, 'text', 'get_pdf_server_info debe responder texto');

    console.log('ok   stdio negocia 2026-07-28 y las herramientas responden');
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error('[protocol-smoke] FAIL', error);
  process.exitCode = 1;
});
