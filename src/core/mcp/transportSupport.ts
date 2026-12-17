/** Piezas del transporte stdio que no dependen de su estado: lanzamiento sin shell, mensajes JSON-RPC y cierre de procesos. */

import { isRecord } from "../utils.ts";
import type { ProviderTool, ProviderCallResult } from "../types/provider.ts";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { StdioServerConfig } from "../config/schema.ts";
import type { ToolCallOptions } from "../tools/provider.ts";

/** Tope de una línea de salida del servidor sin salto de línea: un mensaje JSON-RPC es una línea; más que esto no es una respuesta, es un servidor descontrolado. */
export const MAX_STDOUT_BUFFER_CHARS = 32 * 1024 * 1024;


/**
 * ¿Hace falta un shell para lanzar `command`? Solo en Windows y solo para un script `.cmd`/`.bat` (como `npx`): Node no los lanza sin shell. Un `.exe`
 * (`node`, `uvx`) se lanza directo, así que los argumentos no pasan por ningún shell ni se reinterpretan. Se busca como lo hace Windows: cada carpeta
 * del PATH y, sin extensión, cada una de PATHEXT; manda la primera coincidencia. Si no se encuentra nada, sin shell (el fallo es un "no existe" claro).
 */
export function needsShell(
  command: string,
  env: { readonly platform?: string; readonly path?: string; readonly pathExt?: string; readonly exists?: (file: string) => boolean } = {},
): boolean {
  if ((env.platform ?? process.platform) !== "win32") return false;
  const win = path.win32;
  const exists = env.exists ?? fs.existsSync;
  const scripts = new Set([".cmd", ".bat"]);
  const ext = win.extname(command).toLowerCase();
  if (ext === ".cmd" || ext === ".bat") return true;
  if (ext === ".exe" || ext === ".com") return false;
  const dirs = /[\\/]/.test(command) ? [""] : (env.path ?? process.env.PATH ?? "").split(";").filter(Boolean);
  const exts = (env.pathExt ?? process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean).map((e) => e.toLowerCase());
  for (const dir of dirs) {
    for (const e of exts) {
      if (exists(win.join(dir, command + e))) return scripts.has(e);
    }
  }
  return false;
}


export class MCPTransportError extends Error {
  constructor(public readonly serverName: string, message: string, public readonly cause?: unknown) {
    super(`[MCP Server '${serverName}' Transport Error] ${message}`);
    this.name = "MCPTransportError";
  }
}


export interface IMCPTransport {
  readonly serverName: string;
  readonly config: StdioServerConfig;
  listTools(): Promise<ProviderTool[]>;
  callTool(name: string, args: Record<string, unknown>, options?: Pick<ToolCallOptions, "signal" | "timeoutMs">): Promise<ProviderCallResult>;
  isConnected(): boolean;
  reconnect(): Promise<void>;
  close?(): Promise<void>;
}


/** Lo que este cliente lee de un mensaje JSON-RPC del servidor (respuesta a una petición, o petición/notificación del servidor). */
interface JsonRpcMessage {
  readonly id?: unknown;
  readonly method?: unknown;
  readonly result?: unknown;
  readonly error?: { readonly code?: unknown; readonly message?: unknown };
}


/** `null` si la línea no es un objeto JSON. */
export function parseRpcMessage(line: string): JsonRpcMessage | null {
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}


/** Cuánto se espera, como máximo, a que el proceso hijo salga tras pedirle que termine. */
export const TERMINATE_GRACE_MS = 2_000;


/**
 * Termina el proceso hijo (en Windows, todo su árbol: `/T`, forzado con `/F`, para no dejar `cmd.exe` huérfanos) y espera a que salga, con un tope.
 * Así `reconnect()` no arranca el servidor nuevo mientras el viejo todavía está cerrándose.
 */
export async function terminateProcess(child: ChildProcess, graceMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const forceKill = (): void => {
    try {
      child.kill("SIGKILL");
    } catch {
      // Último recurso: si ni `SIGKILL` pudo enviarse, el proceso ya no existe.
    }
  };
  if (child.pid && process.platform === "win32") {
    const killer = spawn("taskkill", ["/pid", child.pid.toString(), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    killer.once("error", forceKill);
  } else {
    try {
      child.kill("SIGTERM");
    } catch {
      // El fallo al terminar el proceso se ignora.
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    exited,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, graceMs);
    }),
  ]);
  clearTimeout(timer);
}

