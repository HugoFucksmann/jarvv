/**
 * Proveedor nativo `jarvis_files_write` (grupo de escritura y manipulación de archivos).
 *
 * Aislado de `jarvis_files_read` (`files_read/`) y sin integración aún a D1/D2.
 * Todas las dependencias externas (entorno, directorios permitidos, reloj, papelera,
 * drivers por formato) se inyectan por opciones para poder probar sin Windows.
 */

import { getUserEnvironment, type UserEnvironment } from "../../core/environment.ts";
import type { ToolCallOptions, ToolProvider } from "../../core/tools/provider.ts";
import { toolFail as fail } from "../../core/tools/result.ts";
import type { ProviderCallResult, ProviderTool } from "../../core/types/provider.ts";
import {
  DEFAULT_ARCHIVE_MAX_ENTRIES,
  DEFAULT_ARCHIVE_MAX_EXTRACT_BYTES,
  DEFAULT_ARCHIVE_MAX_INPUT_BYTES,
  DEFAULT_ARCHIVE_TIMEOUT_MS,
  runArchiveFiles,
} from "./archiveFiles.ts";
import { DEFAULT_CONVERT_TIMEOUT_MS, runConvertFile, type ConvertDriver } from "./convertFile.ts";
import {
  DEFAULT_COPY_MAX_BYTES,
  DEFAULT_COPY_MAX_ENTRIES,
  DEFAULT_COPY_TIMEOUT_MS,
  runCopyFile,
} from "./copyFile.ts";
import { runCreateFolder } from "./createFolder.ts";
import { DEFAULT_DELETE_TIMEOUT_MS, runDeleteFile, type TrashHandler } from "./deleteFile.ts";
import { DEFAULT_EDIT_MAX_FILE_BYTES, runEditFile } from "./editFile.ts";
import { runMoveFile } from "./moveFile.ts";
import { runWriteFile, type WriteFileDriver } from "./writeFile.ts";

const FILES_WRITE_SERVER = "jarvis_files_write";
const CREATE_FOLDER = "create_folder";
const WRITE_FILE = "write_file";
const EDIT_FILE = "edit_file";
const COPY_FILE = "copy_file";
const MOVE_FILE = "move_file";
const DELETE_FILE = "delete_file";
const ARCHIVE_FILES = "archive_files";
const CONVERT_FILE = "convert_file";

export type { ConvertDriver, ConvertRequest, ConvertResultInfo } from "./convertFile.ts";
export type { TrashHandler } from "./deleteFile.ts";
export type { WriteDriverContext, WriteFileDriver, WriteMode } from "./writeFile.ts";

// Solo el esquema (tipos, enums y límites): el criterio de cada herramienta y la ayuda de sus parámetros que lee el modelo están en `core/tools/catalog/`.
const CREATE_FOLDER_TOOL: ProviderTool = {
  name: CREATE_FOLDER,
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string" },
    },
    required: ["path"],
    additionalProperties: false,
  },
};

const WRITE_FILE_TOOL: ProviderTool = {
  name: WRITE_FILE,
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string" },
      content: { type: "string" },
      mode: {
        type: "string",
        enum: ["rewrite", "append", "create_only"],
      },
      createFolders: {
        type: "boolean",
      },
      encoding: {
        type: "string",
        enum: ["utf8", "latin1"],
      },
    },
    required: ["path", "content"],
    additionalProperties: false,
  },
};

const EDIT_FILE_TOOL: ProviderTool = {
  name: EDIT_FILE,
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string" },
      oldText: { type: "string" },
      newText: { type: "string" },
      replaceAll: { type: "boolean" },
      expectedReplacements: { type: "integer" },
    },
    required: ["path", "oldText", "newText"],
    additionalProperties: false,
  },
};

const COPY_FILE_TOOL: ProviderTool = {
  name: COPY_FILE,
  inputSchema: {
    type: "object",
    properties: {
      source: { type: "string" },
      destination: { type: "string" },
      overwrite: { type: "boolean" },
      recursive: { type: "boolean" },
    },
    required: ["source", "destination"],
    additionalProperties: false,
  },
};

const MOVE_FILE_TOOL: ProviderTool = {
  name: MOVE_FILE,
  inputSchema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          // Estas dos descripciones sí las lee el modelo: el catálogo solo anota el parámetro de primer nivel (`items`), no los campos de sus elementos.
          properties: {
            source: { type: "string", description: "Existing source path." },
            destination: { type: "string", description: "Target destination path." },
          },
          required: ["source", "destination"],
          additionalProperties: false,
        },
      },
      overwrite: { type: "boolean" },
    },
    required: ["items"],
    additionalProperties: false,
  },
};

const DELETE_FILE_TOOL: ProviderTool = {
  name: DELETE_FILE,
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string" },
      recursive: { type: "boolean" },
      permanent: { type: "boolean" },
    },
    required: ["path"],
    additionalProperties: false,
  },
};

const ARCHIVE_FILES_TOOL: ProviderTool = {
  name: ARCHIVE_FILES,
  inputSchema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["compress", "extract"],
      },
      sources: {
        type: "array",
        items: { type: "string" },
      },
      source: {
        type: "string",
      },
      destination: {
        type: "string",
      },
      overwrite: {
        type: "boolean",
      },
      includeHidden: {
        type: "boolean",
      },
    },
    required: ["action", "destination"],
    additionalProperties: false,
  },
};

const CONVERT_FILE_TOOL: ProviderTool = {
  name: CONVERT_FILE,
  inputSchema: {
    type: "object",
    properties: {
      source: { type: "string" },
      destination: { type: "string" },
      format: { type: "string" },
      width: { type: "integer" },
      height: { type: "integer" },
      quality: { type: "integer" },
      overwrite: { type: "boolean" },
    },
    required: ["source"],
    additionalProperties: false,
  },
};

const TOOLS: readonly ProviderTool[] = [
  CREATE_FOLDER_TOOL,
  WRITE_FILE_TOOL,
  EDIT_FILE_TOOL,
  COPY_FILE_TOOL,
  MOVE_FILE_TOOL,
  DELETE_FILE_TOOL,
  ARCHIVE_FILES_TOOL,
  CONVERT_FILE_TOOL,
];

interface FilesWriteProviderOptions {
  readonly allowedDirectories?: () => readonly string[];
  readonly environment?: () => Promise<UserEnvironment>;
  readonly now?: () => number;
  readonly platform?: NodeJS.Platform;
  readonly trashHandler?: TrashHandler;
  readonly writeDrivers?: readonly WriteFileDriver[];
  readonly convertDriver?: ConvertDriver;
  readonly editMaxFileBytes?: number;
  readonly copyTimeoutMs?: number;
  readonly copyMaxEntries?: number;
  readonly copyMaxBytes?: number;
  readonly deleteTimeoutMs?: number;
  readonly archiveTimeoutMs?: number;
  readonly archiveMaxEntries?: number;
  readonly archiveMaxInputBytes?: number;
  readonly archiveMaxExtractBytes?: number;
  readonly convertTimeoutMs?: number;
}

export class FilesWriteProvider implements ToolProvider {
  readonly name = FILES_WRITE_SERVER;
  readonly version = "1.0.0";

  private readonly getAllowedDirectories: () => readonly string[];
  private readonly getEnvironment: () => Promise<UserEnvironment>;
  private readonly now: () => number;
  private readonly platform: NodeJS.Platform;
  private readonly trashHandler: TrashHandler | undefined;
  private readonly writeDrivers: readonly WriteFileDriver[] | undefined;
  private readonly convertDriver: ConvertDriver | undefined;
  private readonly editMaxFileBytes: number;
  private readonly copyTimeoutMs: number;
  private readonly copyMaxEntries: number;
  private readonly copyMaxBytes: number;
  private readonly deleteTimeoutMs: number;
  private readonly archiveTimeoutMs: number;
  private readonly archiveMaxEntries: number;
  private readonly archiveMaxInputBytes: number;
  private readonly archiveMaxExtractBytes: number;
  private readonly convertTimeoutMs: number;

  constructor(options: FilesWriteProviderOptions = {}) {
    this.getAllowedDirectories = options.allowedDirectories ?? (() => []);
    this.getEnvironment = options.environment ?? getUserEnvironment;
    this.now = options.now ?? (() => Date.now());
    this.platform = options.platform ?? process.platform;
    this.trashHandler = options.trashHandler;
    this.writeDrivers = options.writeDrivers;
    this.convertDriver = options.convertDriver;
    this.editMaxFileBytes = options.editMaxFileBytes ?? DEFAULT_EDIT_MAX_FILE_BYTES;
    this.copyTimeoutMs = options.copyTimeoutMs ?? DEFAULT_COPY_TIMEOUT_MS;
    this.copyMaxEntries = options.copyMaxEntries ?? DEFAULT_COPY_MAX_ENTRIES;
    this.copyMaxBytes = options.copyMaxBytes ?? DEFAULT_COPY_MAX_BYTES;
    this.deleteTimeoutMs = options.deleteTimeoutMs ?? DEFAULT_DELETE_TIMEOUT_MS;
    this.archiveTimeoutMs = options.archiveTimeoutMs ?? DEFAULT_ARCHIVE_TIMEOUT_MS;
    this.archiveMaxEntries = options.archiveMaxEntries ?? DEFAULT_ARCHIVE_MAX_ENTRIES;
    this.archiveMaxInputBytes = options.archiveMaxInputBytes ?? DEFAULT_ARCHIVE_MAX_INPUT_BYTES;
    this.archiveMaxExtractBytes = options.archiveMaxExtractBytes ?? DEFAULT_ARCHIVE_MAX_EXTRACT_BYTES;
    this.convertTimeoutMs = options.convertTimeoutMs ?? DEFAULT_CONVERT_TIMEOUT_MS;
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
      case CREATE_FOLDER:
        return runCreateFolder(
          args,
          { getAllowedDirectories: this.getAllowedDirectories, getEnvironment: this.getEnvironment },
          { signal: options.signal },
        );
      case WRITE_FILE:
        return runWriteFile(
          args,
          {
            getAllowedDirectories: this.getAllowedDirectories,
            getEnvironment: this.getEnvironment,
            drivers: this.writeDrivers,
          },
          { signal: options.signal },
        );
      case EDIT_FILE:
        return runEditFile(
          args,
          {
            getAllowedDirectories: this.getAllowedDirectories,
            getEnvironment: this.getEnvironment,
            maxFileBytes: this.editMaxFileBytes,
          },
          { signal: options.signal },
        );
      case COPY_FILE:
        return runCopyFile(
          args,
          {
            getAllowedDirectories: this.getAllowedDirectories,
            getEnvironment: this.getEnvironment,
            now: this.now,
            defaultTimeoutMs: this.copyTimeoutMs,
            maxEntries: this.copyMaxEntries,
            maxBytes: this.copyMaxBytes,
          },
          { signal: options.signal, timeoutMs: options.timeoutMs },
        );
      case MOVE_FILE:
        return runMoveFile(
          args,
          {
            getAllowedDirectories: this.getAllowedDirectories,
            getEnvironment: this.getEnvironment,
            now: this.now,
            defaultTimeoutMs: this.copyTimeoutMs,
            maxEntries: this.copyMaxEntries,
            maxBytes: this.copyMaxBytes,
          },
          { signal: options.signal, timeoutMs: options.timeoutMs },
        );
      case DELETE_FILE:
        return runDeleteFile(
          args,
          {
            getAllowedDirectories: this.getAllowedDirectories,
            getEnvironment: this.getEnvironment,
            platform: this.platform,
            trashHandler: this.trashHandler,
            defaultTimeoutMs: this.deleteTimeoutMs,
          },
          { signal: options.signal, timeoutMs: options.timeoutMs },
        );
      case ARCHIVE_FILES:
        return runArchiveFiles(
          args,
          {
            getAllowedDirectories: this.getAllowedDirectories,
            getEnvironment: this.getEnvironment,
            now: this.now,
            defaultTimeoutMs: this.archiveTimeoutMs,
            maxEntries: this.archiveMaxEntries,
            maxInputBytes: this.archiveMaxInputBytes,
            maxExtractBytes: this.archiveMaxExtractBytes,
          },
          { signal: options.signal, timeoutMs: options.timeoutMs },
        );
      case CONVERT_FILE:
        return runConvertFile(
          args,
          {
            getAllowedDirectories: this.getAllowedDirectories,
            getEnvironment: this.getEnvironment,
            driver: this.convertDriver,
            platform: this.platform,
            defaultTimeoutMs: this.convertTimeoutMs,
          },
          { signal: options.signal, timeoutMs: options.timeoutMs },
        );
      default:
        return fail(`Unknown tool: '${name}'.`);
    }
  }
}
