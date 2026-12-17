/** Escritura de un `.zip` a un archivo temporal (método Store o Deflate según convenga). */

import fs from "node:fs";
import zlib from "node:zlib";
import { promisify } from "node:util";
import { yieldEventLoop } from "../../../core/tools/filePaths.ts";
import { YIELD_EVERY_ENTRIES } from "./types.ts";
import { crc32, toDosDateTime } from "./zipFormat.ts";

const deflateRawAsync = promisify(zlib.deflateRaw);

export interface ZipBuildEntry {
  readonly zipName: string; // POSIX relative path, trailing '/' for directories
  readonly isDir: boolean;
  readonly uncompressed: Buffer;
  readonly mtime: Date;
}

interface CentralRecord {
  readonly nameBuf: Buffer;
  readonly method: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly dosTime: number;
  readonly dosDate: number;
  readonly externalAttrs: number;
  readonly localHeaderOffset: number;
}

export async function writeZipArchive(
  tempPath: string,
  entries: readonly ZipBuildEntry[],
  signal?: AbortSignal,
): Promise<{ readonly totalUncompressedBytes: number; readonly entryCount: number }> {
  const fd = await fs.promises.open(tempPath, "wx");
  const centralRecords: CentralRecord[] = [];
  let offset = 0;
  let totalUncompressedBytes = 0;

  try {
    for (let i = 0; i < entries.length; i++) {
      if (signal?.aborted) throw new Error("Archive operation cancelled");
      if (i > 0 && i % YIELD_EVERY_ENTRIES === 0) await yieldEventLoop();

      const entry = entries[i];
      const nameBuf = Buffer.from(entry.zipName, "utf8");
      const { dosTime, dosDate } = toDosDateTime(entry.mtime);

      let method = 0; // Store
      let payload = entry.uncompressed;
      let entryCrc = 0;

      if (!entry.isDir) {
        totalUncompressedBytes += entry.uncompressed.length;
        entryCrc = crc32(entry.uncompressed);
        if (entry.uncompressed.length > 0) {
          const deflated = await deflateRawAsync(entry.uncompressed, { level: 6 });
          if (deflated.length < entry.uncompressed.length) {
            method = 8; // Deflate
            payload = deflated;
          }
        }
      }

      // Local file header (30 bytes + name)
      const localHeader = Buffer.alloc(30);
      localHeader.writeUInt32LE(0x04034b50, 0);
      localHeader.writeUInt16LE(20, 4); // version needed: 2.0
      localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
      localHeader.writeUInt16LE(method, 8);
      localHeader.writeUInt16LE(dosTime, 10);
      localHeader.writeUInt16LE(dosDate, 12);
      localHeader.writeUInt32LE(entryCrc, 14);
      localHeader.writeUInt32LE(payload.length, 18);
      localHeader.writeUInt32LE(entry.uncompressed.length, 22);
      localHeader.writeUInt16LE(nameBuf.length, 26);
      localHeader.writeUInt16LE(0, 28); // extra len

      const localHeaderOffset = offset;
      await fd.write(localHeader);
      await fd.write(nameBuf);
      if (payload.length > 0) await fd.write(payload);

      offset += 30 + nameBuf.length + payload.length;

      centralRecords.push({
        nameBuf,
        method,
        crc: entryCrc,
        compressedSize: payload.length,
        uncompressedSize: entry.uncompressed.length,
        dosTime,
        dosDate,
        externalAttrs: entry.isDir ? 0x10 : 0,
        localHeaderOffset,
      });
    }

    const centralStartOffset = offset;
    let centralSize = 0;

    for (const rec of centralRecords) {
      const cd = Buffer.alloc(46);
      cd.writeUInt32LE(0x02014b50, 0);
      cd.writeUInt16LE(20, 4); // version made by
      cd.writeUInt16LE(20, 6); // version needed
      cd.writeUInt16LE(0x0800, 8); // UTF-8 flag
      cd.writeUInt16LE(rec.method, 10);
      cd.writeUInt16LE(rec.dosTime, 12);
      cd.writeUInt16LE(rec.dosDate, 14);
      cd.writeUInt32LE(rec.crc, 16);
      cd.writeUInt32LE(rec.compressedSize, 20);
      cd.writeUInt32LE(rec.uncompressedSize, 24);
      cd.writeUInt16LE(rec.nameBuf.length, 28);
      cd.writeUInt16LE(0, 30); // extra len
      cd.writeUInt16LE(0, 32); // comment len
      cd.writeUInt16LE(0, 34); // disk number start
      cd.writeUInt16LE(0, 36); // internal attrs
      cd.writeUInt32LE(rec.externalAttrs, 38);
      cd.writeUInt32LE(rec.localHeaderOffset, 42);

      await fd.write(cd);
      await fd.write(rec.nameBuf);
      centralSize += 46 + rec.nameBuf.length;
    }

    // End of Central Directory (22 bytes)
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4); // disk number
    eocd.writeUInt16LE(0, 6); // disk with central dir
    eocd.writeUInt16LE(centralRecords.length, 8);
    eocd.writeUInt16LE(centralRecords.length, 10);
    eocd.writeUInt32LE(centralSize, 12);
    eocd.writeUInt32LE(centralStartOffset, 16);
    eocd.writeUInt16LE(0, 20); // comment length
    await fd.write(eocd);

    return { totalUncompressedBytes, entryCount: centralRecords.length };
  } finally {
    await fd.close();
  }
}
