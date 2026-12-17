/**
 * `jarvis_system`: herramienta `system_info`.
 *
 * Secciones:
 * - Clásicas: `overview`, `hardware`, `os`, `disks`, `services`, `dev_tools`.
 * - Nuevas del grupo `system`: `network`, `processes`, `ports`, `datetime`.
 *
 * Completamente aislada de `src/tools/files/` (sin importaciones cruzadas) y totalmente
 * inyectable mediante `SystemReader` para pruebas deterministas sin Windows.
 */

import { toolFail as fail } from "../../core/tools/result.ts";
import type { ProviderCallResult } from "../../core/types/provider.ts";
import type { SystemInfoDeps } from "./systemInfo/types.ts";
import { parseArgs } from "./systemInfo/args.ts";
import { cancelledResult, SECTION_RUNNERS } from "./systemInfo/sections.ts";

export async function runSystemInfo(
  rawArgs: Record<string, unknown>,
  deps: SystemInfoDeps,
  options: { readonly signal?: AbortSignal } = {},
): Promise<ProviderCallResult> {
  if (options.signal?.aborted) return cancelledResult();

  const parsed = parseArgs(rawArgs);
  if (!parsed.ok) return fail(parsed.message);
  return SECTION_RUNNERS[parsed.args.section]({ reader: deps.reader, signal: options.signal, args: parsed.args });
}
