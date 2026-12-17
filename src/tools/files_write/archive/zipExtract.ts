/** Extracción de las entradas de un `.zip` con control de symlinks, topes y CRC reales. */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { promisify } from "node:util";
import { formatSize, isCanonicalDescendant, isCanonicalWithinAllowedDirs, yieldEventLoop } from "../../../core/tools/filePaths.ts";
import { YIELD_EVERY_ENTRIES } from "./types.ts";
import { crc32 } from "./zipFormat.ts";
import { sanitizeZipEntryRelPath } from "./zipReader.ts";
import type { ParsedCentralEntry } from "./zipReader.ts";

const inflateRawAsync = promisify(zlib.inflateRaw);

async function assertNoSymlinkSegments(realDest: string, relParts: readonly string[], rawName: string): Promise<void> {
  let cursor = realDest;
  for (let i = 0; i < relParts.length; i++) {
    cursor = path.join(cursor, relParts[i]);
    try {
      const lst = await fs.promises.lstat(cursor);
      if (lst.isSymbolicLink()) {
        throw new Error(`[DENIED] Refusing to extract '${rawName}' through symbolic link '${cursor}'.`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        // Ni este segmento ni los más profundos existen todavía en disco.
        return;
      }
      throw error;
    }
  }
}

export async function extractZipEntries(params: {
  readonly zipBuf: Buffer;
  readonly entries: readonly ParsedCentralEntry[];
  readonly destinationDir: string;
  readonly allowedDirs: readonly string[];
  readonly home: string;
  readonly overwrite: boolean;
  readonly maxExtractBytes: number;
  readonly now: () => number;
  readonly deadline: number;
  readonly signal?: AbortSignal;
}): Promise<{ readonly filesExtracted: number; readonly dirsCreated: number; readonly bytesExtracted: number }> {
  const { zipBuf, entries, destinationDir, allowedDirs, home, overwrite, maxExtractBytes, now, deadline, signal } = params;

  await fs.promises.mkdir(destinationDir, { recursive: true });
  const realDest = await fs.promises.realpath(destinationDir);
  if (!isCanonicalWithinAllowedDirs(realDest, allowedDirs, home)) {
    throw new Error(`[DENIED] Destination folder '${destinationDir}' resolves outside allowedDirectories.`);
  }

  let filesExtracted = 0;
  let dirsCreated = 0;
  let bytesExtracted = 0;

  for (let i = 0; i < entries.length; i++) {
    if (signal?.aborted) throw new Error("Archive operation cancelled");
    if (now() >= deadline) throw new Error(`Extraction timed out after ${filesExtracted} file(s).`);
    if (i > 0 && i % YIELD_EVERY_ENTRIES === 0) await yieldEventLoop();

    const entry = entries[i];
    if ((entry.flags & 0x0001) !== 0) {
      throw new Error(`Encrypted ZIP entry '${entry.rawName}' is not supported.`);
    }

    const relPosix = sanitizeZipEntryRelPath(entry.rawName);
    if (relPosix === "") continue;

    const relParts = relPosix.split("/");
    const targetPath = path.join(realDest, ...relParts);
    const resolvedCheck = path.resolve(targetPath);
    if (!isCanonicalDescendant(realDest, resolvedCheck) || resolvedCheck === realDest) {
      throw new Error(`[DENIED] ZIP entry escapes destination folder: '${entry.rawName}'.`);
    }

    await assertNoSymlinkSegments(realDest, relParts, entry.rawName);

    if (entry.isDir) {
      await fs.promises.mkdir(resolvedCheck, { recursive: true });
      dirsCreated++;
      continue;
    }

    if (entry.localHeaderOffset + 30 > zipBuf.length) {
      throw new Error(`Corrupted ZIP entry '${entry.rawName}': invalid local header offset.`);
    }
    if (zipBuf.readUInt32LE(entry.localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Corrupted ZIP entry '${entry.rawName}': invalid local header signature.`);
    }

    const localNameLen = zipBuf.readUInt16LE(entry.localHeaderOffset + 26);
    const localExtraLen = zipBuf.readUInt16LE(entry.localHeaderOffset + 28);
    const dataStart = entry.localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > zipBuf.length) {
      throw new Error(`Corrupted ZIP entry '${entry.rawName}': compressed payload out of bounds.`);
    }

    if (bytesExtracted + entry.uncompressedSize > maxExtractBytes) {
      throw new Error(`Extraction exceeded maximum allowed size (${formatSize(maxExtractBytes)}).`);
    }

    const compressedSlice = zipBuf.subarray(dataStart, dataEnd);
    let data: Buffer;
    if (entry.method === 0) {
      data = compressedSlice;
    } else if (entry.method === 8) {
      data = await inflateRawAsync(compressedSlice, {
        maxOutputLength: Math.max(maxExtractBytes - bytesExtracted, 0) + 1,
      });
    } else {
      throw new Error(`Unsupported ZIP compression method (${entry.method}) for '${entry.rawName}'.`);
    }

    if (bytesExtracted + data.length > maxExtractBytes) {
      throw new Error(`Extraction exceeded maximum allowed size (${formatSize(maxExtractBytes)}).`);
    }
    if (crc32(data) !== entry.expectedCrc) {
      throw new Error(`CRC32 mismatch extracting '${entry.rawName}'.`);
    }

    await fs.promises.mkdir(path.dirname(resolvedCheck), { recursive: true });
    // Asegurar de nuevo que ningún ancestro ni el archivo destino sea symlink antes de escribir
    const realParent = await fs.promises.realpath(path.dirname(resolvedCheck));
    if (!isCanonicalDescendant(realDest, realParent)) {
      throw new Error(`[DENIED] Parent folder of '${entry.rawName}' resolves outside destination.`);
    }
    await assertNoSymlinkSegments(realDest, relParts, entry.rawName);

    await fs.promises.writeFile(resolvedCheck, data, { flag: overwrite ? "w" : "wx" });
    filesExtracted++;
    bytesExtracted += data.length;
  }

  return { filesExtracted, dirsCreated, bytesExtracted };
}
