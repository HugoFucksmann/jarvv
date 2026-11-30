export interface MCPTool {
  name: string;
  /** Los proveedores nativos no la traen (el modelo recibe el criterio del catálogo, `tools/modelSchema.ts`); un servidor MCP externo sí. */
  description?: string;
  inputSchema: {
    type?: string;
    properties?: Record<string, unknown>;
    required?: string[];
    [key: string]: unknown;
  };
}

export interface MCPContentItem {
  type: string;
  text?: string;
  data?: unknown;
  [key: string]: unknown;
}

export interface MCPCallResult {
  content: MCPContentItem[];
  isError?: boolean;
  success?: boolean;
  truncated?: boolean;
  [key: string]: unknown;
}