/**
 * `jarvis_files_write`: herramienta `archive_files`.
 *
 * Comprime y extrae archivos `.zip` en Node.js puro (`node:zlib`) sin dependencias externas:
 * - `compress`: acepta múltiples rutas (`sources`) de archivos y carpetas; valida `allowedDirectories`,
 *   bloquea enlaces simbólicos que escapan de su raíz o de `allowedDirectories`, aplica topes de
 *   entradas/bytes/plazo/`AbortSignal` y escribe de forma atómica vía archivo temporal.
 * - `extract`: valida EOCD y Directorio Central, protege contra Zip Slip (rutas `..`, absolutas,
 *   letras de unidad Windows, bytes NUL y salida del directorio destino) y contra Zip Bombs
 *   controlando entradas totales y bytes reales descomprimidos (nunca confía solo en la cabecera).
 */

import { effectiveTimeoutMs } from "../../core/tools/filePaths.ts";
import { cancelledResult, toolFail as fail } from "../../core/tools/result.ts";
import type { ProviderCallResult } from "../../core/types/provider.ts";
import { DEFAULT_ARCHIVE_TIMEOUT_MS, DEFAULT_ARCHIVE_MAX_ENTRIES, DEFAULT_ARCHIVE_MAX_INPUT_BYTES, DEFAULT_ARCHIVE_MAX_EXTRACT_BYTES } from "./archive/types.ts";
import type { ArchiveFilesDeps, ArchiveContext } from "./archive/types.ts";
import { compressAction } from "./archive/compress.ts";
import { extractAction } from "./archive/extract.ts";
export { DEFAULT_ARCHIVE_TIMEOUT_MS, DEFAULT_ARCHIVE_MAX_ENTRIES, DEFAULT_ARCHIVE_MAX_INPUT_BYTES, DEFAULT_ARCHIVE_MAX_EXTRACT_BYTES } from "./archive/types.ts";

const VALID_ACTIONS = ["compress", "extract"] as const;
type ArchiveAction = (typeof VALID_ACTIONS)[number];

export async function runArchiveFiles(
  rawArgs: Record<string, unknown>,
  deps: ArchiveFilesDeps,
  options: { readonly signal?: AbortSignal; readonly timeoutMs?: number } = {},
): Promise<ProviderCallResult> {
  if (options.signal?.aborted) return cancelledResult();

  if (typeof rawArgs.action !== "string" || !(VALID_ACTIONS as readonly string[]).includes(rawArgs.action)) {
    return fail(`'action' is required and must be one of: ${VALID_ACTIONS.join(", ")}.`);
  }
  const action = rawArgs.action as ArchiveAction;

  let overwrite = false;
  if (rawArgs.overwrite !== undefined && rawArgs.overwrite !== null) {
    if (typeof rawArgs.overwrite !== "boolean") return fail("'overwrite' must be true or false.");
    overwrite = rawArgs.overwrite;
  }

  let includeHidden = false;
  if (rawArgs.includeHidden !== undefined && rawArgs.includeHidden !== null) {
    if (typeof rawArgs.includeHidden !== "boolean") return fail("'includeHidden' must be true or false.");
    includeHidden = rawArgs.includeHidden;
  }

  const limitMs = effectiveTimeoutMs(deps.defaultTimeoutMs ?? DEFAULT_ARCHIVE_TIMEOUT_MS, options.timeoutMs);
  const ctx: ArchiveContext = {
    deps,
    options,
    allowedDirs: deps.getAllowedDirectories(),
    deadline: deps.now() + limitMs,
    maxEntries: deps.maxEntries ?? DEFAULT_ARCHIVE_MAX_ENTRIES,
    maxInputBytes: deps.maxInputBytes ?? DEFAULT_ARCHIVE_MAX_INPUT_BYTES,
    maxExtractBytes: deps.maxExtractBytes ?? DEFAULT_ARCHIVE_MAX_EXTRACT_BYTES,
    overwrite,
    includeHidden,
  };
  return action === "compress" ? compressAction(rawArgs, ctx) : extractAction(rawArgs, ctx);
}
