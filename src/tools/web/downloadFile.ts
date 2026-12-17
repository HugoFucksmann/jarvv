/**
 * `jarvis_web`: herramienta `download_file`.
 *
 * Descarga un archivo desde una URL `http(s)` hacia el disco por stream (sin acumular el cuerpo entero en RAM):
 * - Protección SSRF: valida esquema `http`/`https`, rechaza credenciales en la URL, valida DNS e IPs privadas,
 *   loopback, link-local y metadatos cloud (incluidos redireccionamientos manuales hasta un tope de saltos).
 * - Valida `allowedDirectories` en el destino y limpia archivos `.part` incompletos ante fallo, exceso o cancelación.
 * - Limpia siempre timers y listeners de `AbortSignal` en `finally`.
 */

import fs from "node:fs";
import { effectiveTimeoutMs as computeEffectiveTimeoutMs, formatSize, joinEntryPath, tempSuffix } from "../../core/tools/filePaths.ts";
import { cancelledResult, toolResult, toolFail as fail } from "../../core/tools/result.ts";
import type { ProviderCallResult } from "../../core/types/provider.ts";
import { errorMessage } from "../../core/utils.ts";
import { DEFAULT_DOWNLOAD_TIMEOUT_MS, DEFAULT_DOWNLOAD_MAX_BYTES, parseArgs } from "./download/args.ts";
import type { DownloadFileDeps } from "./download/args.ts";
import { defaultLookupHost } from "./download/ssrf.ts";
import { sanitizeFileName, filenameFromHeadersOrUrl } from "./download/destination.ts";
import { createLinkedController, writeBodyStreamToFile } from "./download/transfer.ts";
import { resolveDestination, declaredSizeProblem, destinationProblem } from "./download/destination.ts";
import { fetchFollowingRedirects } from "./download/transfer.ts";
export { isPrivateOrReservedIp } from "./download/ssrf.ts";

export async function runDownloadFile(
  rawArgs: Record<string, unknown>,
  deps: DownloadFileDeps,
  options: { readonly signal?: AbortSignal; readonly timeoutMs?: number } = {},
): Promise<ProviderCallResult> {
  if (options.signal?.aborted) return cancelledResult();

  const defaultMaxBytes = deps.maxBytes ?? DEFAULT_DOWNLOAD_MAX_BYTES;
  const defaultTimeout = deps.defaultTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;
  const parsed = parseArgs(rawArgs, defaultMaxBytes, defaultTimeout);
  if (!parsed.ok) return fail(parsed.message);
  const args = parsed.args;

  const effectiveTimeoutMs = computeEffectiveTimeoutMs(args.timeoutMs, options.timeoutMs, 1_000);
  const allowedDirs = deps.getAllowedDirectories();

  const target = await resolveDestination(args, deps, allowedDirs);
  if (!target.ok) return target.result;
  const { destination, userHome } = target.value;

  const linked = createLinkedController(effectiveTimeoutMs, options.signal);
  let partPath: string | undefined;

  try {
    const fetched = await fetchFollowingRedirects(args.url, {
      fetchFn: deps.fetchFn ?? fetch,
      lookupHost: deps.lookupHost ?? defaultLookupHost,
      allowPrivate: deps.allowPrivateNetwork === true,
      signal: linked.controller.signal,
    });
    if (!fetched.ok) return fetched.result;
    const { response, finalUrl } = fetched.value;

    // Desde acá la respuesta tiene cuerpo sin leer: si se rechaza la descarga, se cancela para liberar la conexión.
    const reject = async (result: ProviderCallResult): Promise<ProviderCallResult> => {
      await response.body?.cancel().catch(() => {});
      return result;
    };

    if (!response.ok) {
      return reject(fail(`Download failed with HTTP ${response.status} ${response.statusText || ""}`.trim(), { httpStatus: response.status }));
    }
    const tooLarge = declaredSizeProblem(response, args.maxBytes);
    if (tooLarge !== null) return reject(tooLarge);

    const finalPath =
      "file" in destination
        ? destination.file
        : joinEntryPath(
            destination.folder,
            args.filename !== undefined ? sanitizeFileName(args.filename) : filenameFromHeadersOrUrl(response.headers, finalUrl),
          );
    const unwritable = await destinationProblem(finalPath, allowedDirs, userHome, args.overwrite);
    if (unwritable !== null) return reject(unwritable);

    partPath = `${finalPath}.jarvis-dl-${tempSuffix()}.part`;
    let bytesDownloaded = 0;

    if (response.body === null) {
      await fs.promises.writeFile(partPath, Buffer.alloc(0), { flag: "wx" });
    } else {
      bytesDownloaded = await writeBodyStreamToFile(response.body, partPath, args.maxBytes, linked.controller.signal);
    }

    await fs.promises.rename(partPath, finalPath);
    partPath = undefined;

    const contentType = response.headers.get("content-type")?.split(";")[0]?.trim() || "application/octet-stream";
    const text = `status: ok · downloaded ${finalUrl.toString()} -> ${finalPath} (${formatSize(bytesDownloaded)}, ${contentType})`;

    return toolResult({
      text,
      raw: text,
      data: {
        state: "ok",
        url: finalUrl.toString(),
        path: finalPath,
        bytes: bytesDownloaded,
        contentType,
        httpStatus: response.status,
        truncated: false,
      },
    });
  } catch (error) {
    if (options.signal?.aborted) return cancelledResult();
    if (linked.didTimeout()) {
      return fail(`Download timed out after ${effectiveTimeoutMs} ms.`, { reason: "timeout" });
    }
    return fail(`Download failed: ${errorMessage(error)}`);
  } finally {
    linked.cleanup();
    if (partPath !== undefined) {
      await fs.promises.rm(partPath, { force: true }).catch(() => {});
    }
  }
}
