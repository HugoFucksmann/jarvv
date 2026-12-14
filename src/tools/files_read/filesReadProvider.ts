/**
 * Proveedor nativo `jarvis_files_read` (grupo `files_read`: `find_files`, `list_folder`, `search_content`, `read_file` y `recall_history`, el historial de tareas, doc 06 §5).
 *
 * Aislado del grupo de escritura (`jarvis_files_write`) y de los demás proveedores: cada uno vive en su carpeta.
 * Todas las dependencias externas entran por opciones para pruebas deterministas.
 */

import { getUserEnvironment, type UserEnvironment } from "../../core/environment.ts";
import type { ToolCallOptions, ToolProvider } from "../../core/tools/provider.ts";
import { toolFail as fail, toolResult } from "../../core/tools/result.ts";
import { renderHistory } from "../../core/history/index.ts";
import type { HistoryEntry, HistoryQuery } from "../../core/history/index.ts";
import { ENTITY_KINDS } from "../../core/session/types.ts";
import type { EntityKind } from "../../core/session/types.ts";
import {
  DEFAULT_FIND_MAX_DEPTH,
  DEFAULT_FIND_MAX_ENTRIES,
  DEFAULT_FIND_TIMEOUT_MS,
  runFindFiles,
} from "./findFiles.ts";
import {
  DEFAULT_LIST_TIMEOUT_MS,
  runListFolder,
} from "./listFolder.ts";
import type { ProviderCallResult, ProviderTool } from "../../core/types/provider.ts";
import { runReadFile } from "./readFile.ts";
import {
  DEFAULT_SEARCH_MAX_DEPTH,
  DEFAULT_SEARCH_MAX_FILE_BYTES,
  DEFAULT_SEARCH_MAX_FILES,
  DEFAULT_SEARCH_TIMEOUT_MS,
  runSearchContent,
} from "./searchContent.ts";

const FILES_READ_SERVER = "jarvis_files_read";
const READ_FILE = "read_file";
const SEARCH_CONTENT = "search_content";
const FIND_FILES = "find_files";
const LIST_FOLDER = "list_folder";
const RECALL_HISTORY = "recall_history";

/** Búsqueda en el índice episódico (`core/history`), inyectada por la raíz de composición. */
export type HistorySearch = (query: HistoryQuery) => readonly HistoryEntry[];

// Solo el esquema (tipos, enums y límites): el criterio de cada herramienta y la ayuda de sus parámetros que lee el modelo están en `core/tools/catalog/`.
const READ_FILE_TOOL: ProviderTool = {
  name: READ_FILE,
  inputSchema: {
    type: "object",
    properties: {
      path: {
        type: "string",
      },
      offset: {
        type: "integer",
      },
      limit: {
        type: "integer",
      },
      encoding: {
        type: "string",
        enum: ["utf8", "latin1"],
      },
    },
    required: ["path"],
    additionalProperties: false,
  },
};

const FIND_FILES_TOOL: ProviderTool = {
  name: FIND_FILES,
  inputSchema: {
    type: "object",
    properties: {
      pattern: {
        type: "string",
      },
      path: {
        type: "string",
      },
      type: {
        type: "string",
        enum: ["file", "folder", "any"],
      },
      maxResults: {
        type: "integer",
      },
    },
    required: ["pattern"],
    additionalProperties: false,
  },
};

const LIST_FOLDER_TOOL: ProviderTool = {
  name: LIST_FOLDER,
  inputSchema: {
    type: "object",
    properties: {
      path: {
        type: "string",
      },
      sortBy: {
        type: "string",
        enum: ["name", "size", "modified"],
      },
      order: {
        type: "string",
        enum: ["asc", "desc"],
      },
      type: {
        type: "string",
        enum: ["file", "folder", "any"],
      },
      extensions: {
        type: "array",
        items: { type: "string" },
      },
      depth: {
        type: "integer",
      },
      limit: {
        type: "integer",
      },
      includeHidden: {
        type: "boolean",
      },
    },
    required: ["path"],
    additionalProperties: false,
  },
};

const SEARCH_CONTENT_TOOL: ProviderTool = {
  name: SEARCH_CONTENT,
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
      },
      path: {
        type: "string",
      },
      filePattern: {
        type: "string",
      },
      regex: {
        type: "boolean",
      },
      caseSensitive: {
        type: "boolean",
      },
      maxResults: {
        type: "integer",
      },
      maxMatchesPerFile: {
        type: "integer",
      },
      includeHidden: {
        type: "boolean",
      },
    },
    required: ["query"],
    additionalProperties: false,
  },
};

const RECALL_HISTORY_TOOL: ProviderTool = {
  name: RECALL_HISTORY,
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      kind: { type: "string", enum: [...ENTITY_KINDS] },
      limit: { type: "integer" },
    },
    additionalProperties: false,
  },
};

const TOOLS: readonly ProviderTool[] = [FIND_FILES_TOOL, LIST_FOLDER_TOOL, SEARCH_CONTENT_TOOL, READ_FILE_TOOL, RECALL_HISTORY_TOOL];

/** `YYYY-MM-DD` (hora local) al comienzo (`end: false`) o al final del día; `undefined` si falta; `null` si es inválida. */
function dayOf(value: unknown, end: boolean): number | undefined | null {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return null;
  const [y, m, d] = value.trim().split("-").map(Number);
  const at = end ? new Date(y, m - 1, d, 23, 59, 59, 999) : new Date(y, m - 1, d);
  return Number.isNaN(at.getTime()) ? null : at.getTime();
}

/** `recall_history`: busca en el índice episódico que le pasa la raíz de composición. */
function runRecallHistory(args: Record<string, unknown>, history: HistorySearch | undefined): ProviderCallResult {
  if (history === undefined) return fail("History is not available.");
  const from = dayOf(args.from, false);
  const to = dayOf(args.to, true);
  if (from === null || to === null) return fail("from and to must be dates as YYYY-MM-DD.");
  const kind = args.kind;
  if (kind !== undefined && !(ENTITY_KINDS as readonly unknown[]).includes(kind)) return fail(`kind must be one of: ${ENTITY_KINDS.join(", ")}.`);
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (query === "" && from === undefined && to === undefined && kind === undefined) return fail("Give query, a date range or kind.");
  const limit = typeof args.limit === "number" && Number.isInteger(args.limit) ? args.limit : undefined;
  const base = {
    ...(query === "" ? {} : { query }),
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    ...(limit === undefined ? {} : { limit }),
  };
  let found = history(kind === undefined ? base : { ...base, kind: kind as EntityKind });
  // El modelo agrega `kind` aunque el pedido no lo pida, y una tarea cortada no deja entidades: sin resultados, se busca sin el filtro de tipo y se dice.
  let note = "";
  if (found.length === 0 && kind !== undefined && (query !== "" || from !== undefined || to !== undefined)) {
    found = history(base);
    if (found.length > 0) note = `\nnote: nothing matched kind '${String(kind)}'; these match without it.`;
  }
  const text = renderHistory(found) + note;
  return toolResult({ text, raw: text, data: { state: found.length === 0 ? "empty" : "found", count: found.length, truncated: false } });
}

interface FilesReadProviderOptions {
  readonly allowedDirectories?: () => readonly string[];
  readonly environment?: () => Promise<UserEnvironment>;
  readonly now?: () => number;
  readonly searchTimeoutMs?: number;
  readonly searchMaxDepth?: number;
  readonly searchMaxFiles?: number;
  readonly searchMaxFileBytes?: number;
  readonly findTimeoutMs?: number;
  readonly findMaxDepth?: number;
  readonly findMaxEntries?: number;
  readonly listTimeoutMs?: number;
  /** Índice de tareas pasadas para `recall_history`; sin él, la herramienta responde que no hay historial. */
  readonly history?: HistorySearch;
}

export class FilesReadProvider implements ToolProvider {
  readonly name = FILES_READ_SERVER;
  readonly version = "1.0.0";

  private readonly getAllowedDirectories: () => readonly string[];
  private readonly getEnvironment: () => Promise<UserEnvironment>;
  private readonly now: () => number;
  private readonly searchTimeoutMs: number;
  private readonly searchMaxDepth: number;
  private readonly searchMaxFiles: number;
  private readonly searchMaxFileBytes: number;
  private readonly findTimeoutMs: number;
  private readonly findMaxDepth: number;
  private readonly findMaxEntries: number;
  private readonly listTimeoutMs: number;
  private readonly history: HistorySearch | undefined;

  constructor(options: FilesReadProviderOptions = {}) {
    this.getAllowedDirectories = options.allowedDirectories ?? (() => []);
    this.getEnvironment = options.environment ?? getUserEnvironment;
    this.now = options.now ?? (() => Date.now());
    this.searchTimeoutMs = options.searchTimeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;
    this.searchMaxDepth = options.searchMaxDepth ?? DEFAULT_SEARCH_MAX_DEPTH;
    this.searchMaxFiles = options.searchMaxFiles ?? DEFAULT_SEARCH_MAX_FILES;
    this.searchMaxFileBytes = options.searchMaxFileBytes ?? DEFAULT_SEARCH_MAX_FILE_BYTES;
    this.findTimeoutMs = options.findTimeoutMs ?? DEFAULT_FIND_TIMEOUT_MS;
    this.findMaxDepth = options.findMaxDepth ?? DEFAULT_FIND_MAX_DEPTH;
    this.findMaxEntries = options.findMaxEntries ?? DEFAULT_FIND_MAX_ENTRIES;
    this.listTimeoutMs = options.listTimeoutMs ?? DEFAULT_LIST_TIMEOUT_MS;
    this.history = options.history;
  }

  async listTools(): Promise<ProviderTool[]> {
    return [...TOOLS];
  }

  isConnected(): boolean {
    return true;
  }

  async reconnect(): Promise<void> {}

  async callTool(name: string, args: Record<string, unknown>, options: ToolCallOptions = {}): Promise<ProviderCallResult> {
    switch (name) {
      case FIND_FILES:
        return runFindFiles(
          args,
          {
            getAllowedDirectories: this.getAllowedDirectories,
            getEnvironment: this.getEnvironment,
            now: this.now,
            defaultTimeoutMs: this.findTimeoutMs,
            maxDepth: this.findMaxDepth,
            maxEntries: this.findMaxEntries,
          },
          { signal: options.signal, timeoutMs: options.timeoutMs },
        );
      case LIST_FOLDER:
        return runListFolder(
          args,
          {
            getAllowedDirectories: this.getAllowedDirectories,
            getEnvironment: this.getEnvironment,
            now: this.now,
            defaultTimeoutMs: this.listTimeoutMs,
          },
          { signal: options.signal, timeoutMs: options.timeoutMs },
        );
      case READ_FILE:
        return runReadFile(
          args,
          {
            getAllowedDirectories: this.getAllowedDirectories,
            getEnvironment: this.getEnvironment,
          },
          { signal: options.signal },
        );
      case SEARCH_CONTENT:
        return runSearchContent(
          args,
          {
            getAllowedDirectories: this.getAllowedDirectories,
            getEnvironment: this.getEnvironment,
            now: this.now,
            defaultTimeoutMs: this.searchTimeoutMs,
            maxDepth: this.searchMaxDepth,
            maxFiles: this.searchMaxFiles,
            maxFileBytes: this.searchMaxFileBytes,
          },
          { signal: options.signal, timeoutMs: options.timeoutMs },
        );
      case RECALL_HISTORY:
        return runRecallHistory(args, this.history);
      default:
        return fail(`Unknown tool: '${name}'.`);
    }
  }
}
