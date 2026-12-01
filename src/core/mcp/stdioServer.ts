/**
 * Base de los proveedores que son un servidor MCP externo por stdio: delega en él la conexión, el listado y las llamadas.
 * Cada servidor concreto fija su nombre y versión y puede filtrar las llamadas antes de delegar.
 */

import type { ProviderCallResult, ProviderTool } from "../types/provider.ts";
import type { ToolCallOptions, ToolProvider } from "../tools/provider.ts";
import type { IMCPTransport } from "./transport.ts";

export abstract class StdioMcpServer implements ToolProvider {
  abstract readonly name: string;
  abstract readonly version: string;

  constructor(protected readonly transport: IMCPTransport) {}

  isConnected(): boolean {
    return this.transport.isConnected();
  }

  async reconnect(): Promise<void> {
    await this.transport.reconnect();
  }

  async close(): Promise<void> {
    await this.transport.close?.();
  }

  listTools(): Promise<ProviderTool[]> {
    return this.transport.listTools();
  }

  callTool(name: string, args: Record<string, unknown>, options?: ToolCallOptions): Promise<ProviderCallResult> {
    return this.transport.callTool(name, args, options);
  }
}
