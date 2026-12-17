/** Lectura segura del Directorio Central de un `.zip` y validación de los nombres de entrada (Zip Slip). */


export interface ParsedCentralEntry {
  readonly rawName: string;
  readonly method: number;
  readonly flags: number;
  readonly expectedCrc: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
  readonly isDir: boolean;
}

function findEocdOffset(zipBuf: Buffer): number {
  const minOffset = Math.max(0, zipBuf.length - 22 - 65_535);
  for (let i = zipBuf.length - 22; i >= minOffset; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = zipBuf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === zipBuf.length) {
        return i;
      }
    }
  }
  return -1;
}

export function parseCentralDirectory(zipBuf: Buffer, maxEntries: number): ParsedCentralEntry[] {
  if (zipBuf.length < 22) {
    throw new Error("File is too small to be a valid ZIP archive.");
  }
  const eocdOffset = findEocdOffset(zipBuf);
  if (eocdOffset === -1) {
    throw new Error("Invalid ZIP archive: End of Central Directory signature not found.");
  }

  const diskNo = zipBuf.readUInt16LE(eocdOffset + 4);
  const cdDiskNo = zipBuf.readUInt16LE(eocdOffset + 6);
  const entryCount = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuf.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);

  if (diskNo !== 0 || cdDiskNo !== 0) {
    throw new Error("Multi-disk ZIP archives are not supported.");
  }
  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error("ZIP64 archives are not supported yet.");
  }
  if (entryCount > maxEntries) {
    throw new Error(`ZIP archive has ${entryCount} entries, exceeding maxEntries limit (${maxEntries}).`);
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error("Corrupted ZIP archive: Central Directory extends past EOCD.");
  }

  const entries: ParsedCentralEntry[] = [];
  let cursor = cdOffset;

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw new Error("Corrupted ZIP archive: truncated Central Directory entry.");
    }
    if (zipBuf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("Corrupted ZIP archive: invalid Central Directory entry signature.");
    }

    const flags = zipBuf.readUInt16LE(cursor + 8);
    const method = zipBuf.readUInt16LE(cursor + 10);
    const expectedCrc = zipBuf.readUInt32LE(cursor + 16);
    const compressedSize = zipBuf.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuf.readUInt32LE(cursor + 24);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const externalAttrs = zipBuf.readUInt32LE(cursor + 38);
    const localHeaderOffset = zipBuf.readUInt32LE(cursor + 42);

    const nameStart = cursor + 46;
    const nextCursor = nameStart + nameLen + extraLen + commentLen;
    if (nextCursor > cdOffset + cdSize) {
      throw new Error("Corrupted ZIP archive: Central Directory entry overflows bounds.");
    }

    const encoding: BufferEncoding = (flags & 0x0800) !== 0 ? "utf8" : "latin1";
    const rawName = zipBuf.subarray(nameStart, nameStart + nameLen).toString(encoding);
    const isDir = rawName.endsWith("/") || (externalAttrs & 0x10) !== 0;

    entries.push({
      rawName,
      method,
      flags,
      expectedCrc,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      isDir,
    });
    cursor = nextCursor;
  }

  return entries;
}

/** Valida que el nombre dentro del ZIP no intente escape de ruta (Zip Slip). */
export function sanitizeZipEntryRelPath(rawName: string): string {
  if (rawName.includes("\0")) {
    throw new Error(`Unsafe ZIP entry name containing NUL byte.`);
  }
  const normalizedSlashes = rawName.replace(/\\/g, "/");
  if (normalizedSlashes.startsWith("/") || /^[A-Za-z]:/.test(normalizedSlashes)) {
    throw new Error(`[DENIED] Unsafe absolute ZIP entry path: '${rawName}'.`);
  }
  const parts = normalizedSlashes.split("/").filter((seg) => seg !== "" && seg !== ".");
  for (const seg of parts) {
    if (seg === "..") {
      throw new Error(`[DENIED] ZIP path traversal detected in entry '${rawName}'.`);
    }
  }
  if (parts.length === 0) return "";
  return parts.join("/");
}

/** Verifica que ningún segmento ya existente dentro de `realDest` sea un symlink antes de crear o escribir. */
