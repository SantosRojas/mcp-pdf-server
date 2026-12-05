import test from 'node:test';
import assert from 'node:assert/strict';
import { selectTransport } from '../src/startup.js';

test('selectTransport routes stdio and http and rejects unsupported transports', () => {
  assert.equal(selectTransport('stdio'), 'stdio');
  assert.equal(selectTransport('http'), 'http');
  assert.throws(() => selectTransport('https'), /PDF_MCP_TRANSPORT no soportado: https.*stdio o http/);
  assert.throws(() => selectTransport('sse'), /PDF_MCP_TRANSPORT no soportado: sse.*stdio o http/);
});
