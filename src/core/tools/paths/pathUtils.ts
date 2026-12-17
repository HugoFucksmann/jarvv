/** Primitivas de rutas: unir, normalizar, comparar contra una raíz real y carpetas excluidas de los recorridos. */

import { stripExtendedPrefix, isWinPath } from "../../policy/allowedDirs.ts";
import path from "node:path";

/**
 * Carpetas excluidas por defecto durante recorridos descendentes de búsqueda/copia:
 * - `node_modules`, `.git`: árboles enormes de dependencias e historial.
 * - `$recycle.bin`, `recycler`, `.trash`: papelera del sistema.
 * - `system volume information`: metadatos protegidos de volúmenes NTFS.
 * - `windows/winsxs`: almacén de componentes de Windows.
 */
const EXCLUDED_DIR_NAMES: ReadonlySet<string> = new Set([
  "node_modules",
  ".git",
  "$recycle.bin",
  "recycler",
  ".trash",
  "system volume information",
]);

export function isExcludedSubdir(dirName: string, fullPath: string): boolean {
  if (EXCLUDED_DIR_NAMES.has(dirName.toLowerCase())) return true;
  const normalized = fullPath.replace(/\\/g, "/").toLowerCase();
  return normalized.endsWith("/windows/winsxs");
}

/** Une un segmento usando el separador propio de la ruta (Windows o POSIX). */
export function joinEntryPath(dir: string, name: string): string {
  return isWinPath(dir) ? path.win32.join(dir, name) : path.join(dir, name);
}

/** Obtiene el directorio padre respetando rutas Windows y POSIX. */
export function dirnameOf(targetPath: string): string {
  return isWinPath(targetPath) ? path.win32.dirname(targetPath) : path.posix.dirname(targetPath);
}

/** Normaliza una ruta absoluta (Windows o POSIX) quitando prefijos extendidos. */
export function normalizeAbsolutePath(candidate: string): string {
  const clean = stripExtendedPrefix(candidate);
  return isWinPath(clean) ? path.win32.normalize(clean.replace(/\//g, "\\")) : path.resolve(clean);
}

/**
 * Comprueba si `realTarget` coincide con `realRoot` o está dentro de él, sin volver al disco
 * (ambas rutas ya pasaron por `realpath`). Maneja rutas de Windows y POSIX.
 */
export function isCanonicalDescendant(realRoot: string, realTarget: string): boolean {
  const root = stripExtendedPrefix(realRoot);
  const target = stripExtendedPrefix(realTarget);
  if (!root || !target) return false;
  if (isWinPath(root) || isWinPath(target)) {
    if (!isWinPath(root) || !isWinPath(target)) return false;
    const rel = path.win32.relative(root.toLowerCase(), target.toLowerCase());
    return rel === "" || (rel !== ".." && !rel.startsWith("..\\") && !path.win32.isAbsolute(rel));
  }
  const rel = path.posix.relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !path.posix.isAbsolute(rel));
}
