/**
 * Proveedor compuesto: varios proveedores nativos que el motor ve como UNO (`name`).
 *
 * Una ruta tiene un solo servidor (`serverOf(route)`). La ruta `terminal` agrupa `run_command` y las herramientas de sistema (informes de la PC, procesos, ajustes, energía, abrir en
 * pantalla, portapapeles): son comandos de terminal que no hace falta escribir. Cada grupo conserva su módulo (`src/tools/terminal/`, `src/tools/system/`); este compone
 * lo que se lista y reparte cada llamada al que tiene la herramienta. Lo que el proveedor guarda por tarea (procesos vivos de `run_command`) sigue en su módulo.
 */

import type { ToolCallOptions, ToolProvider, ToolRef, TaskEndOutcome } from "../core/tools/provider.ts";
import { toolFail } from "../core/tools/result.ts";
import type { ProviderCallResult, ProviderTool } from "../core/types/provider.ts";

export class CompositeProvider implements ToolProvider {
  readonly name: string;
  readonly version: string;
  readonly dependencies?: readonly ToolRef[];
  private readonly parts: readonly ToolProvider[];

  constructor(name: string, version: string, parts: readonly ToolProvider[]) {
    this.name = name;
    this.version = version;
    this.parts = parts;
    const dependencies = parts.flatMap((p) => p.dependencies ?? []);
    if (dependencies.length > 0) this.dependencies = dependencies;
  }

  /** Las herramientas de cada parte, en el orden de las partes. Un nombre repetido entre partes es un error de composición (no hay a quién llamar). */
  async listTools(): Promise<ProviderTool[]> {
    const lists = await Promise.all(this.parts.map((p) => p.listTools()));
    const seen = new Set<string>();
    const out: ProviderTool[] = [];
    for (const tool of lists.flat()) {
      if (seen.has(tool.name)) throw new Error(`[Composite] '${this.name}': la herramienta '${tool.name}' está en más de un proveedor.`);
      seen.add(tool.name);
      out.push(tool);
    }
    return out;
  }

  async callTool(name: string, args: Record<string, unknown>, options?: ToolCallOptions): Promise<ProviderCallResult> {
    for (const part of this.parts) {
      const tools = await part.listTools();
      if (tools.some((t) => t.name === name)) return part.callTool(name, args, options);
    }
    return toolFail(`Unknown tool: '${name}'.`);
  }

  /** Conectado si alguna parte lo está: la ruta sigue ofreciendo las herramientas de las demás (p. ej. `run_command` solo existe en Windows). */
  isConnected(): boolean {
    return this.parts.some((p) => p.isConnected());
  }

  async reconnect(): Promise<void> {
    await Promise.all(this.parts.map((p) => p.reconnect()));
  }

  async close(): Promise<void> {
    await Promise.all(this.parts.map((p) => p.close?.()));
  }

  async onTaskEnd(taskId: string, outcome: TaskEndOutcome): Promise<void> {
    await Promise.all(this.parts.map((p) => p.onTaskEnd?.(taskId, outcome)));
  }
}
