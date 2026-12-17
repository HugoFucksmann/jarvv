/** Topes por defecto, dependencias inyectadas y contexto común de las acciones de `archive_files`. */

import type { UserEnvironment } from "../../../core/environment.ts";

export const DEFAULT_ARCHIVE_TIMEOUT_MS = 30_000;
export const DEFAULT_ARCHIVE_MAX_ENTRIES = 10_000;
export const DEFAULT_ARCHIVE_MAX_INPUT_BYTES = 256 * 1024 * 1024;
export const DEFAULT_ARCHIVE_MAX_EXTRACT_BYTES = 512 * 1024 * 1024;
export const MAX_SOURCES = 100;
export const YIELD_EVERY_ENTRIES = 64;

export interface ArchiveFilesDeps {
  readonly getAllowedDirectories: () => readonly string[];
  readonly getEnvironment: () => Promise<UserEnvironment>;
  readonly now: () => number;
  readonly defaultTimeoutMs?: number;
  readonly maxEntries?: number;
  readonly maxInputBytes?: number;
  readonly maxExtractBytes?: number;
}

/** Lo que comparten las dos acciones: dependencias, señal, topes y las opciones comunes ya validadas. */
export interface ArchiveContext {
  readonly deps: ArchiveFilesDeps;
  readonly options: { readonly signal?: AbortSignal; readonly timeoutMs?: number };
  readonly allowedDirs: readonly string[];
  readonly deadline: number;
  readonly maxEntries: number;
  readonly maxInputBytes: number;
  readonly maxExtractBytes: number;
  readonly overwrite: boolean;
  readonly includeHidden: boolean;
}
