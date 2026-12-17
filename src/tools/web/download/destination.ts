/** Destino de la descarga y comprobaciones previas a escribir. */

import fs from "node:fs";
import { dirnameOf, formatSize, inspectDestinationTarget, resolveFolderPath, resolvePathTarget } from "../../../core/tools/filePaths.ts";
import { toolFail as fail } from "../../../core/tools/result.ts";
import type { ProviderCallResult } from "../../../core/types/provider.ts";
import type { DownloadFileDeps, ParsedDownloadArgs } from "./args.ts";
import path from "node:path";

/** El resultado de un paso de la descarga: lo que produjo, o la respuesta de error con la que `runDownloadFile` termina. */
export type Step<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly result: ProviderCallResult };

export const stop = (result: ProviderCallResult): { readonly ok: false; readonly result: ProviderCallResult } => ({ ok: false, result });


/** Dónde se guarda: el archivo que pidió el usuario, o una carpeta (el nombre sale de `filename`, de los encabezados o de la URL). */
type Destination = { readonly file: string } | { readonly folder: string };


/** Valida el destino antes de iniciar tráfico de red. */
export async function resolveDestination(
  args: ParsedDownloadArgs,
  deps: DownloadFileDeps,
  allowedDirs: readonly string[],
): Promise<Step<{ readonly destination: Destination; readonly userHome: string }>> {
  if (args.destination !== undefined) {
    const res = await resolvePathTarget(args.destination, deps.getEnvironment, allowedDirs, {
      allowEmptyAsHome: false,
      paramName: "destination",
    });
    if (!res.ok) return stop(fail(res.message, res.denied ? { reason: "denied" } : {}));

    const parent = dirnameOf(res.targetPath);
    try {
      const parentStat = await fs.promises.stat(parent);
      if (!parentStat.isDirectory()) return stop(fail(`Destination parent '${parent}' is not a folder.`));
    } catch {
      return stop(fail(`Destination parent folder does not exist: '${parent}'.`));
    }
    return { ok: true, value: { destination: { file: res.targetPath }, userHome: res.env.home } };
  }

  const folderRes = await resolveFolderPath(args.folder ?? "downloads", deps.getEnvironment, allowedDirs);
  if (!folderRes.ok) return stop(fail(folderRes.message, folderRes.denied ? { reason: "denied" } : {}));
  const env = await deps.getEnvironment();
  return { ok: true, value: { destination: { folder: folderRes.targetPath }, userHome: env.home } };
}


/** El tamaño que declara el servidor (`Content-Length`) ya supera el tope: se rechaza sin descargar. `null` si no hay problema. */
export function declaredSizeProblem(response: Response, maxBytes: number): ProviderCallResult | null {
  const header = response.headers.get("content-length");
  if (header === null) return null;
  const declared = Number(header);
  if (!Number.isFinite(declared) || declared <= maxBytes) return null;
  return fail(`File size (${formatSize(declared)}) exceeds maxBytes limit (${formatSize(maxBytes)}).`, { reason: "too_large", contentLength: declared });
}


/** `allowedDirectories` y enlaces sobre la ruta final resuelta; no se pisa lo que existe salvo `overwrite`. `null` si se puede escribir ahí. */
export async function destinationProblem(finalPath: string, allowedDirs: readonly string[], userHome: string, overwrite: boolean): Promise<ProviderCallResult | null> {
  const inspection = await inspectDestinationTarget(finalPath, allowedDirs, userHome);
  if (inspection.status === "denied") return fail(inspection.message, { reason: "denied" });
  if (inspection.status === "error") return fail(inspection.message);
  if (inspection.status === "exists") {
    if (inspection.isDirectory) return fail(`Destination '${finalPath}' is a folder, not a file.`);
    if (!overwrite) return fail(`Destination already exists: '${finalPath}'. Pass overwrite: true to replace.`, { reason: "already_exists" });
  }
  return null;
}

export function sanitizeFileName(rawName: string): string {
  const base = path.win32.basename(path.posix.basename(rawName.trim()));
  const cleaned = base
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  if (!cleaned || cleaned === "." || cleaned === ".." || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(cleaned)) {
    return "download.bin";
  }
  return cleaned;
}


export function filenameFromHeadersOrUrl(headers: Headers, finalUrl: URL): string {
  const cd = headers.get("content-disposition");
  if (cd) {
    const utf8Match = /filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i.exec(cd);
    if (utf8Match?.[1]) {
      try {
        return sanitizeFileName(decodeURIComponent(utf8Match[1].replace(/^"|"$/g, "")));
      } catch {
        return sanitizeFileName(utf8Match[1]);
      }
    }
    const plainMatch = /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\r\n]+)/i.exec(cd);
    const candidate = plainMatch?.[1] ?? plainMatch?.[2];
    if (candidate) return sanitizeFileName(candidate);
  }

  const segment = finalUrl.pathname.split("/").filter(Boolean).pop();
  if (segment) {
    try {
      return sanitizeFileName(decodeURIComponent(segment));
    } catch {
      return sanitizeFileName(segment);
    }
  }
  return "download.bin";
}
