import { McpServer } from '@modelcontextprotocol/server';
import { registerPdfTools } from './tools/register.js';
import { registerPdfResourcesAndPrompts } from './resources/register.js';
import { getWorkspace, invalidateWorkspace } from './runtime/workspace.js';
import { config } from './config.js';

export function createPdfMcpServer(): McpServer {
  const server = new McpServer({ name: 'mcp-pdf-server', version: config.version });
  registerPdfTools(server);
  registerPdfResourcesAndPrompts(server);
  // MCP roots are the reliable way to know which project is using the server: a global
  // MCP config may spawn the process from a folder unrelated to the open project.
  server.server.oninitialized = () => {
    void getWorkspace(server).catch(() => undefined);
  };
  server.server.setNotificationHandler('notifications/roots/list_changed', async () => {
    invalidateWorkspace(server);
    await getWorkspace(server).catch(() => undefined);
  });
  return server;
}
