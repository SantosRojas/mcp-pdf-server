export type TransportKind = 'stdio' | 'http';

export function selectTransport(transport: string): TransportKind {
  if (transport === 'http') return 'http';
  if (transport !== 'stdio') throw new Error(`PDF_MCP_TRANSPORT no soportado: ${transport}. Usa stdio o http.`);
  return 'stdio';
}
