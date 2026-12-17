/** Acción `extract` de `archive_files`. */

import fs from "node:fs";
import { formatSize, inspectDestinationTarget, resolveExistingPath, resolvePathTarget, pathFailureData } from "../../../core/tools/filePaths.ts";
import { cancelledResult, toolResult, toolFail as fail } from "../../../core/tools/result.ts";
import type { ProviderCallResult } from "../../../core/types/provider.ts";
import { errorMessage } from "../../../core/utils.ts";
import type { ArchiveContext } from "./types.ts";
import { parseCentralDirectory } from "./zipReader.ts";
import { extractZipEntries } from "./zipExtract.ts";

/** Acción `extract`: descomprime un `.zip` en una carpeta, sin salir de ella ni de `allowedDirectories`. */
export async function extractAction(rawArgs: Record<string, unknown>, ctx: ArchiveContext): Promise<ProviderCallResult> {
  const { deps, options, allowedDirs, deadline, maxEntries, maxExtractBytes, overwrite } = ctx;
  if (typeof rawArgs.source !== "string" || rawArgs.source.trim() === "") {
    return fail("'source' is required when action is 'extract': existing .zip file path.");
  }
  if (typeof rawArgs.destination !== "string" || rawArgs.destination.trim() === "") {
    return fail("'destination' is required when action is 'extract': target folder path.");
  }

  const srcResolved = await resolveExistingPath(rawArgs.source, deps.getEnvironment, allowedDirs, {
    expectedKind: "file",
    followSymlinkForAllowedCheck: true,
    paramName: "source",
  });
  if (!srcResolved.ok) {
    return fail(srcResolved.message, pathFailureData(srcResolved));
  }
  if (srcResolved.size > maxExtractBytes) {
    return fail(`Archive '${srcResolved.targetPath}' exceeds maximum allowed size (${formatSize(maxExtractBytes)}).`);
  }

  const dstResolved = await resolvePathTarget(rawArgs.destination, deps.getEnvironment, allowedDirs, {
    allowEmptyAsHome: false,
    paramName: "destination",
  });
  if (!dstResolved.ok) {
    return fail(dstResolved.message, dstResolved.denied ? { reason: "denied" } : {});
  }

  const dstInspection = await inspectDestinationTarget(dstResolved.targetPath, allowedDirs, dstResolved.env.home);
  if (dstInspection.status === "denied") {
    return fail(dstInspection.message, { reason: "denied" });
  }
  if (dstInspection.status === "error") {
    return fail(dstInspection.message);
  }
  if (dstInspection.status === "exists" && !dstInspection.isDirectory) {
    return fail(`Destination '${dstResolved.targetPath}' is a file, not a folder.`);
  }

  try {
    const zipBuf = await fs.promises.readFile(srcResolved.realTarget);
    if (options.signal?.aborted) return cancelledResult();
    const entries = parseCentralDirectory(zipBuf, maxEntries);
    const extracted = await extractZipEntries({
      zipBuf,
      entries,
      destinationDir: dstResolved.targetPath,
      allowedDirs,
      home: dstResolved.env.home,
      overwrite,
      maxExtractBytes,
      now: deps.now,
      deadline,
      signal: options.signal,
    });
    if (options.signal?.aborted) return cancelledResult();

    const text = `status: ok · extracted ${extracted.filesExtracted} file(s) and ${extracted.dirsCreated} folder(s) (${formatSize(extracted.bytesExtracted)}) to ${dstResolved.targetPath}`;
    return toolResult({
      text,
      raw: text,
      data: {
        state: "ok",
        action: "extract",
        source: srcResolved.targetPath,
        destination: dstResolved.targetPath,
        filesExtracted: extracted.filesExtracted,
        dirsCreated: extracted.dirsCreated,
        bytesExtracted: extracted.bytesExtracted,
        truncated: false,
      },
    });
  } catch (error) {
    if (options.signal?.aborted) return cancelledResult();
    const msg = errorMessage(error);
    return fail(msg, {
      ...(msg.startsWith("[DENIED]") ? { reason: "denied" } : (error as NodeJS.ErrnoException).code === "EEXIST" ? { reason: "already_exists" } : {}),
    });
  }
}
