/**
 * JARVIS Core — Registro de proveedores de herramientas: guarda los proveedores (servidores MCP externos y módulos nativos) y es la fuente única de las herramientas
 * disponibles. Las obtiene dinámicamente con `listTools` (sin catálogos estáticos) y las cachea por proveedor; uno que
 * falla queda "no disponible" hasta un refresco forzado.
 */

import { FIXED_TIMEOUTS } from "../timeouts.ts";
import type { ProviderTool } from "../types/provider.ts";
import type { TaskEndOutcome, ToolProvider } from "./provider.ts";
import { errorMessage } from "../utils.ts";

const TOOLS_CACHE_TTL_MS = FIXED_TIMEOUTS.toolsCacheTtlMs;

export class ProviderRegistry {
  private servers: Map<string, ToolProvider> = new Map();
  private toolsCache: Map<
    string,
    {
      tools: ProviderTool[];
      lastFetched: number;
    }
  > = new Map();
  /** Servidores que fallaron al listar herramientas: no se reintentan solos, solo con un refresco forzado. */
  private unavailableServers: Map<string, { reason: string; since: number }> = new Map();

  constructor(customServers?: Record<string, ToolProvider> | ToolProvider[]) {
    if (customServers) {
      const serverList = Array.isArray(customServers) ? customServers : Object.values(customServers);
      for (const server of serverList) {
        this.registerProvider(server);
      }
    }
  }

  registerProvider(server: ToolProvider) {
    this.servers.set(server.name, server);
    this.toolsCache.delete(server.name);
    this.unavailableServers.delete(server.name);
  }

  getProvider(name: string): ToolProvider | undefined {
    return this.servers.get(name);
  }

  /** Herramientas descubiertas de un servidor MCP; `forceRefresh` ignora la caché y el estado "no disponible". */
  async getDiscoveredTools(serverName: string, forceRefresh = false): Promise<ProviderTool[]> {
    const server = this.servers.get(serverName);
    if (!server) return [];

    if (!forceRefresh && this.unavailableServers.has(serverName)) {
      const cached = this.toolsCache.get(serverName);
      return cached ? cached.tools : [];
    }

    const cached = this.toolsCache.get(serverName);
    const now = Date.now();

    if (!forceRefresh && cached && now - cached.lastFetched < TOOLS_CACHE_TTL_MS) {
      return cached.tools;
    }

    if (forceRefresh) {
      this.unavailableServers.delete(serverName);
    }

    try {
      const tools = await server.listTools();
      this.toolsCache.set(serverName, { tools, lastFetched: now });
      this.unavailableServers.delete(serverName);
      return tools;
    } catch (err) {
      const reason = errorMessage(err);
      this.unavailableServers.set(serverName, { reason, since: Date.now() });
      console.error(`[Registry] ${serverName} error=${reason}`);
      return cached ? cached.tools : [];
    }
  }

  async discoverAll(forceRefresh = false): Promise<Record<string, ProviderTool[]>> {
    const entries = await Promise.all(
      Array.from(this.servers.values(), async (server) => [server.name, await this.getDiscoveredTools(server.name, forceRefresh)] as const)
    );
    return Object.fromEntries(entries);
  }

  /** Instantánea síncrona de las herramientas ya cacheadas en memoria (sin consultar a los servidores MCP). */
  getCachedTools(): Record<string, ProviderTool[]> {
    const out: Record<string, ProviderTool[]> = {};
    for (const server of this.servers.values()) {
      const cached = this.toolsCache.get(server.name);
      out[server.name] = cached ? cached.tools : [];
    }
    return out;
  }

  /** Avisa a todos los proveedores que terminó una tarea (cierre de lo que dejó corriendo). Nunca lanza: un fallo se informa. */
  async notifyTaskEnd(taskId: string, outcome: TaskEndOutcome): Promise<void> {
    await Promise.allSettled(
      Array.from(this.servers.values(), async (server) => {
        try {
          await server.onTaskEnd?.(taskId, outcome);
        } catch (err) {
          console.warn(`[Registry] ${server.name}.onTaskEnd falló: ${errorMessage(err)}`);
        }
      }),
    );
  }

  getUnavailableServers(): Record<string, { reason: string; since: number }> {
    const out: Record<string, { reason: string; since: number }> = {};
    for (const [name, info] of this.unavailableServers.entries()) {
      out[name] = info;
    }
    return out;
  }

  /** ¿Existe la herramienta? Si no está en la caché, refresca el catálogo una vez antes de darla por inexistente. */
  async validateToolExists(serverName: string, toolName: string): Promise<boolean> {
    const tools = await this.getDiscoveredTools(serverName);
    if (tools.some((t) => t.name === toolName)) return true;
    const refreshed = await this.getDiscoveredTools(serverName, true);
    return refreshed.some((t) => t.name === toolName);
  }
}