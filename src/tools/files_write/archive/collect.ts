/** Reúne los archivos y carpetas de origen de `compress` con los topes de entradas y bytes. */

import fs from "node:fs";
import path from "node:path";
import type { UserEnvironment } from "../../../core/environment.ts";
import { formatSize, isCanonicalDescendant, isCanonicalWithinAllowedDirs, isExcludedSubdir, joinEntryPath, resolveExistingPath, yieldEventLoop } from "../../../core/tools/filePaths.ts";
import { errorMessage } from "../../../core/utils.ts";
import { YIELD_EVERY_ENTRIES } from "./types.ts";
import type { ZipBuildEntry } from "./zipWriter.ts";

export async function collectCompressEntries(params: {
  readonly sources: readonly string[];
  readonly getEnvironment: () => Promise<UserEnvironment>;
  readonly allowedDirs: readonly string[];
  readonly destinationCanon: string;
  readonly includeHidden: boolean;
  readonly maxEntries: number;
  readonly maxInputBytes: number;
  readonly now: () => number;
  readonly deadline: number;
  readonly signal?: AbortSignal;
}): Promise<{ readonly ok: true; readonly entries: readonly ZipBuildEntry[] } | { readonly ok: false; readonly denied?: boolean; readonly cancelled?: boolean; readonly message: string }> {
  const { sources, getEnvironment, allowedDirs, destinationCanon, includeHidden, maxEntries, maxInputBytes, now, deadline, signal } = params;
  const collected: ZipBuildEntry[] = [];
  const usedNames = new Set<string>();
  let totalBytes = 0;

  for (const rawSource of sources) {
    if (signal?.aborted) return { ok: false, cancelled: true, message: "cancelled" };

    const resolved = await resolveExistingPath(rawSource, getEnvironment, allowedDirs, {
      expectedKind: "any",
      followSymlinkForAllowedCheck: true,
      paramName: "sources",
    });
    if (!resolved.ok) {
      return { ok: false, denied: resolved.denied, message: resolved.message };
    }

    if (resolved.isDirectory && isCanonicalDescendant(resolved.realTarget, destinationCanon)) {
      return {
        ok: false,
        message: `Destination archive '${destinationCanon}' cannot be inside source folder '${resolved.targetPath}'.`,
      };
    }

    const baseName = path.basename(resolved.targetPath);
    if (!resolved.isDirectory) {
      if (collected.length + 1 > maxEntries) {
        return { ok: false, message: `Archive exceeded maxEntries limit (${maxEntries}).` };
      }
      if (totalBytes + resolved.size > maxInputBytes) {
        return { ok: false, message: `Archive input exceeded maxBytes limit (${formatSize(maxInputBytes)}).` };
      }
      if (usedNames.has(baseName)) {
        return { ok: false, message: `Duplicate entry name '${baseName}' in sources.` };
      }
      usedNames.add(baseName);
      const buf = await fs.promises.readFile(resolved.realTarget);
      const st = await fs.promises.stat(resolved.realTarget);
      collected.push({ zipName: baseName, isDir: false, uncompressed: buf, mtime: st.mtime });
      totalBytes += buf.length;
      continue;
    }

    const realRoot = resolved.realTarget;
    const visitedDirs = new Set<string>([realRoot]);
    const queue: Array<{ readonly dirPath: string; readonly zipPrefix: string }> = [
      { dirPath: resolved.targetPath, zipPrefix: `${baseName}/` },
    ];
    if (!usedNames.has(`${baseName}/`)) {
      usedNames.add(`${baseName}/`);
      const rootSt = await fs.promises.stat(realRoot);
      collected.push({ zipName: `${baseName}/`, isDir: true, uncompressed: Buffer.alloc(0), mtime: rootSt.mtime });
    }

    for (let qi = 0; qi < queue.length; qi++) {
      if (signal?.aborted) return { ok: false, cancelled: true, message: "cancelled" };
      if (now() >= deadline) return { ok: false, message: "Compression timed out while scanning source folders." };

      const current = queue[qi];
      const dirEntries = await fs.promises.readdir(current.dirPath, { withFileTypes: true });
      for (const entry of dirEntries) {
        if (signal?.aborted) return { ok: false, cancelled: true, message: "cancelled" };
        if (now() >= deadline) return { ok: false, message: "Compression timed out while scanning source folders." };
        if (!includeHidden && entry.name.startsWith(".")) continue;

        const fullPath = joinEntryPath(current.dirPath, entry.name);
        let isDir = entry.isDirectory();
        let isFile = entry.isFile();
        let realTarget = fullPath;

        if (entry.isSymbolicLink()) {
          try {
            realTarget = await fs.promises.realpath(fullPath);
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            return {
              ok: false,
              message:
                code === "ENOENT" || code === "ENOTDIR"
                  ? `Cannot compress broken symbolic link '${fullPath}'.`
                  : `Cannot resolve symbolic link '${fullPath}': ${errorMessage(error)}`,
            };
          }
          if (!isCanonicalDescendant(realRoot, realTarget) || !isCanonicalWithinAllowedDirs(realTarget, allowedDirs, resolved.env.home)) {
            return {
              ok: false,
              denied: true,
              message: `[DENIED] Symbolic link '${fullPath}' points outside source tree or allowedDirectories.`,
            };
          }
          const st = await fs.promises.stat(realTarget);
          isDir = st.isDirectory();
          isFile = st.isFile();
        }

        if (isDir) {
          if (isExcludedSubdir(entry.name, fullPath)) continue;
          if (visitedDirs.has(realTarget)) continue;
          visitedDirs.add(realTarget);
          if (collected.length + 1 > maxEntries) {
            return { ok: false, message: `Archive exceeded maxEntries limit (${maxEntries}).` };
          }
          const zipDirName = `${current.zipPrefix}${entry.name}/`;
          const st = await fs.promises.stat(realTarget);
          usedNames.add(zipDirName);
          collected.push({ zipName: zipDirName, isDir: true, uncompressed: Buffer.alloc(0), mtime: st.mtime });
          queue.push({ dirPath: fullPath, zipPrefix: zipDirName });
        } else if (isFile) {
          if (collected.length + 1 > maxEntries) {
            return { ok: false, message: `Archive exceeded maxEntries limit (${maxEntries}).` };
          }
          const st = await fs.promises.stat(realTarget);
          if (totalBytes + st.size > maxInputBytes) {
            return { ok: false, message: `Archive input exceeded maxBytes limit (${formatSize(maxInputBytes)}).` };
          }
          const zipFileName = `${current.zipPrefix}${entry.name}`;
          if (usedNames.has(zipFileName)) continue;
          usedNames.add(zipFileName);
          const buf = await fs.promises.readFile(realTarget);
          totalBytes += buf.length;
          collected.push({ zipName: zipFileName, isDir: false, uncompressed: buf, mtime: st.mtime });
        }

        if (collected.length % YIELD_EVERY_ENTRIES === 0) await yieldEventLoop();
      }
    }
  }

  return { ok: true, entries: collected };
}
