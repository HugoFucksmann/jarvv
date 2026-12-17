/** Acción `compress` de `archive_files`. */

import fs from "node:fs";
import path from "node:path";
import { canonicalPath } from "../../../core/policy/allowedDirs.ts";
import { dirnameOf, formatSize, inspectDestinationTarget, isCanonicalWithinAllowedDirs, joinEntryPath, resolvePathTarget, tempSuffix } from "../../../core/tools/filePaths.ts";
import { cancelledResult, toolResult, toolFail as fail } from "../../../core/tools/result.ts";
import type { ProviderCallResult } from "../../../core/types/provider.ts";
import { errorMessage } from "../../../core/utils.ts";
import { MAX_SOURCES } from "./types.ts";
import type { ArchiveContext } from "./types.ts";
import { writeZipArchive } from "./zipWriter.ts";
import { collectCompressEntries } from "./collect.ts";

/** Acción `compress`: junta los orígenes en un `.zip` (se escribe a un temporal y se renombra al terminar). */
export async function compressAction(rawArgs: Record<string, unknown>, ctx: ArchiveContext): Promise<ProviderCallResult> {
  const { deps, options, allowedDirs, deadline, maxEntries, maxInputBytes, overwrite, includeHidden } = ctx;
  if (!Array.isArray(rawArgs.sources) || rawArgs.sources.length === 0) {
    return fail("'sources' is required when action is 'compress' (non-empty array of file/folder paths).");
  }
  if (rawArgs.sources.length > MAX_SOURCES) {
    return fail(`'sources' supports at most ${MAX_SOURCES} entries.`);
  }
  const sources: string[] = [];
  for (let i = 0; i < rawArgs.sources.length; i++) {
    const s = rawArgs.sources[i];
    if (typeof s !== "string" || s.trim() === "") {
      return fail(`sources[${i}] must be a non-empty path string.`);
    }
    sources.push(s.trim());
  }
  if (typeof rawArgs.destination !== "string" || rawArgs.destination.trim() === "") {
    return fail("'destination' is required: output .zip file path.");
  }

  const dstResolved = await resolvePathTarget(rawArgs.destination, deps.getEnvironment, allowedDirs, {
    allowEmptyAsHome: false,
    paramName: "destination",
  });
  if (!dstResolved.ok) {
    return fail(dstResolved.message, dstResolved.denied ? { reason: "denied" } : {});
  }

  const dstPath = dstResolved.targetPath;
  if (!dstPath.toLowerCase().endsWith(".zip")) {
    return fail(`Only '.zip' archives are supported for 'destination' (got '${dstPath}').`);
  }

  const parentDir = dirnameOf(dstPath);
  let realParentDir: string;
  try {
    const parentStat = await fs.promises.stat(parentDir);
    if (!parentStat.isDirectory()) return fail(`Destination parent '${parentDir}' is not a folder.`);
    realParentDir = await fs.promises.realpath(parentDir);
    if (!isCanonicalWithinAllowedDirs(realParentDir, allowedDirs, dstResolved.env.home)) {
      return fail(`[DENIED] Destination parent '${parentDir}' resolves outside allowedDirectories.`, { reason: "denied" });
    }
  } catch {
    return fail(`Destination parent folder does not exist: '${parentDir}'.`);
  }

  const dstInspection = await inspectDestinationTarget(dstPath, allowedDirs, dstResolved.env.home);
  if (dstInspection.status === "denied") {
    return fail(dstInspection.message, { reason: "denied" });
  }
  if (dstInspection.status === "error") {
    return fail(dstInspection.message);
  }
  if (dstInspection.status === "exists") {
    if (dstInspection.isDirectory) return fail(`Destination '${dstPath}' is a folder, not a file.`);
    if (!overwrite) {
      return fail(`Destination archive already exists: '${dstPath}'. Pass overwrite: true to replace.`, {
        reason: "already_exists",
      });
    }
  }

  const destinationCanon = canonicalPath(joinEntryPath(realParentDir, path.basename(dstPath)));
  const gathered = await collectCompressEntries({
    sources,
    getEnvironment: deps.getEnvironment,
    allowedDirs,
    destinationCanon,
    includeHidden,
    maxEntries,
    maxInputBytes,
    now: deps.now,
    deadline,
    signal: options.signal,
  });
  if (!gathered.ok) {
    if (gathered.cancelled) return cancelledResult();
    return fail(gathered.message, gathered.denied ? { reason: "denied" } : {});
  }

  const tempZip = `${dstPath}.jarvis-zip-${tempSuffix()}.tmp`;
  try {
    const written = await writeZipArchive(tempZip, gathered.entries, options.signal);
    if (options.signal?.aborted) return cancelledResult();
    await fs.promises.rename(tempZip, dstPath);
    const outStat = await fs.promises.stat(dstPath);

    const text = `status: ok · compressed ${written.entryCount} entry(ies) (${formatSize(written.totalUncompressedBytes)} -> ${formatSize(outStat.size)}) into ${dstPath}`;
    return toolResult({
      text,
      raw: text,
      data: {
        state: "ok",
        action: "compress",
        destination: dstPath,
        entries: written.entryCount,
        uncompressedBytes: written.totalUncompressedBytes,
        archiveBytes: outStat.size,
        truncated: false,
      },
    });
  } catch (error) {
    if (options.signal?.aborted) return cancelledResult();
    return fail(`Compression failed: ${errorMessage(error)}`);
  } finally {
    await fs.promises.rm(tempZip, { force: true }).catch(() => {});
  }
}

