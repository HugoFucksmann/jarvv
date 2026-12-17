/** Resolución de rutas contra `allowedDirectories`, enlaces simbólicos y destinos. */

import fs from "node:fs";
import type { UserEnvironment } from "../../environment.ts";
import { checkAllowedDirectory, expandHome, isAnyAbsolute, isPathInsideCanonical, stripExtendedPrefix } from "../../policy/allowedDirs.ts";
import { errorMessage } from "../../utils.ts";
import { KNOWN_ALIASES, resolveAlias } from "./aliases.ts";
import { normalizeAbsolutePath } from "./pathUtils.ts";

type ResolvedFolder =
  | { readonly ok: true; readonly targetPath: string; readonly realRoot: string }
  | { readonly ok: false; readonly denied: boolean; readonly message: string };

export type ResolvedTarget =
  | { readonly ok: true; readonly targetPath: string; readonly env: UserEnvironment }
  | { readonly ok: false; readonly denied: boolean; readonly message: string };

export type ResolvedExistingTarget =
  | {
      readonly ok: true;
      readonly targetPath: string;
      readonly realTarget: string;
      readonly isFile: boolean;
      readonly isDirectory: boolean;
      readonly isSymlink: boolean;
      readonly size: number;
      readonly mtimeMs: number;
      readonly env: UserEnvironment;
    }
  | { readonly ok: false; readonly denied: boolean; readonly notFound?: boolean; readonly message: string };

/** Datos de error de una ruta que no se pudo resolver: el motivo (`denied`, `not_found`) para quien lee el resultado. Una ruta que falla por otra causa no lleva motivo. */
export function pathFailureData(failure: { readonly denied: boolean; readonly notFound?: boolean }): Record<string, unknown> {
  if (failure.denied) return { reason: "denied" };
  return failure.notFound === true ? { reason: "not_found" } : {};
}

/**
 * Resuelve una ruta o alias (`home`, `desktop`, `documents`, `downloads`, `~/...`) sin exigir que exista todavía,
 * validando `allowedDirectories` (incluyendo ancestros con symlinks mediante `checkAllowedDirectory`).
 */
export async function resolvePathTarget(
  rawPath: string | undefined,
  getEnv: () => Promise<UserEnvironment>,
  allowedDirs: readonly string[],
  options: { readonly allowEmptyAsHome?: boolean; readonly paramName?: string } = {},
): Promise<ResolvedTarget> {
  const paramName = options.paramName ?? "path";
  let env: UserEnvironment;
  try {
    env = await getEnv();
  } catch (error) {
    return { ok: false, denied: false, message: `Could not read user environment: ${errorMessage(error)}` };
  }

  const trimmed = rawPath?.trim() ?? "";
  if (trimmed.includes("\0")) {
    return { ok: false, denied: false, message: `'${paramName}' contains invalid null bytes.` };
  }

  let candidate: string;
  if (trimmed === "") {
    if (!options.allowEmptyAsHome) {
      return { ok: false, denied: false, message: `'${paramName}' is required and must not be empty.` };
    }
    candidate = env.home;
  } else {
    const aliased = resolveAlias(trimmed, env);
    if (aliased.found) {
      candidate = aliased.path;
    } else if (aliased.missingAlias !== undefined) {
      return {
        ok: false,
        denied: false,
        message: `Known folder '${aliased.missingAlias}' is not available in this environment.`,
      };
    } else {
      candidate = expandHome(trimmed, env.home);
    }
  }

  const cleanCandidate = stripExtendedPrefix(candidate);
  if (!isAnyAbsolute(cleanCandidate)) {
    return {
      ok: false,
      denied: false,
      message: `'${paramName}' must be an absolute path or one of: ${KNOWN_ALIASES.join(", ")} (got '${trimmed}').`,
    };
  }

  const normalizedDirs = allowedDirs.map((d) => d.trim()).filter((d) => d !== "");
  if (normalizedDirs.length > 0) {
    const check = checkAllowedDirectory(candidate, normalizedDirs, { home: env.home });
    if (!check.allowed) {
      if (check.reason === "outside") {
        return {
          ok: false,
          denied: true,
          message: `[DENIED] Path '${cleanCandidate}' is outside allowedDirectories (${normalizedDirs.join(", ")}).`,
        };
      }
      return {
        ok: false,
        denied: false,
        message: `Path '${cleanCandidate}' could not be resolved.`,
      };
    }
  }

  return {
    ok: true,
    targetPath: normalizeAbsolutePath(cleanCandidate),
    env,
  };
}

/** Verifica si una ruta canónica ya resuelta permanece dentro de `allowedDirs` (cuando no está vacío). */
export function isCanonicalWithinAllowedDirs(
  canonicalTarget: string,
  allowedDirs: readonly string[],
  home: string,
): boolean {
  const normalizedDirs = allowedDirs.map((d) => d.trim()).filter((d) => d !== "");
  if (normalizedDirs.length === 0) return true;
  return normalizedDirs.some((dir) => isPathInsideCanonical(expandHome(dir, home), canonicalTarget));
}

/**
 * Resuelve la carpeta pedida (alias o ruta absoluta), valida `allowedDirectories` y verifica
 * que exista y sea un directorio accesible.
 */
export async function resolveFolderPath(
  rawPath: string | undefined,
  getEnv: () => Promise<UserEnvironment>,
  allowedDirs: readonly string[],
): Promise<ResolvedFolder> {
  const resolved = await resolvePathTarget(rawPath, getEnv, allowedDirs, { allowEmptyAsHome: true, paramName: "path" });
  if (!resolved.ok) return resolved;

  const { targetPath, env } = resolved;
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(targetPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { ok: false, denied: false, message: `Folder does not exist: '${targetPath}'.` };
    }
    if (code === "EACCES" || code === "EPERM") {
      return { ok: false, denied: false, message: `Cannot access folder '${targetPath}': permission denied.` };
    }
    return { ok: false, denied: false, message: `Cannot access folder '${targetPath}': ${errorMessage(error)}` };
  }

  if (!stat.isDirectory()) {
    return { ok: false, denied: false, message: `'${targetPath}' is a file, not a folder.` };
  }

  let realRoot: string;
  try {
    realRoot = await fs.promises.realpath(targetPath);
  } catch (error) {
    return { ok: false, denied: false, message: `Cannot resolve folder '${targetPath}': ${errorMessage(error)}` };
  }

  if (!isCanonicalWithinAllowedDirs(realRoot, allowedDirs, env.home)) {
    return {
      ok: false,
      denied: true,
      message: `[DENIED] Folder '${targetPath}' resolves outside allowedDirectories.`,
    };
  }

  return { ok: true, targetPath, realRoot };
}

/**
 * Resuelve un archivo o carpeta existente validando `allowedDirectories`, enlaces simbólicos
 * y el tipo esperado (`file`, `directory`, `any`).
 */
export async function resolveExistingPath(
  rawPath: string | undefined,
  getEnv: () => Promise<UserEnvironment>,
  allowedDirs: readonly string[],
  options: {
    readonly expectedKind?: "any" | "file" | "directory";
    readonly followSymlinkForAllowedCheck?: boolean;
    readonly paramName?: string;
  } = {},
): Promise<ResolvedExistingTarget> {
  const expectedKind = options.expectedKind ?? "any";
  const followCheck = options.followSymlinkForAllowedCheck ?? true;
  const resolved = await resolvePathTarget(rawPath, getEnv, allowedDirs, {
    allowEmptyAsHome: false,
    paramName: options.paramName ?? "path",
  });
  if (!resolved.ok) return resolved;

  const { targetPath, env } = resolved;
  let lst: fs.Stats;
  try {
    lst = await fs.promises.lstat(targetPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { ok: false, denied: false, notFound: true, message: `Path does not exist: '${targetPath}'.` };
    }
    if (code === "EACCES" || code === "EPERM") {
      return { ok: false, denied: false, message: `Cannot access '${targetPath}': permission denied.` };
    }
    return { ok: false, denied: false, message: `Cannot access '${targetPath}': ${errorMessage(error)}` };
  }

  const isSymlink = lst.isSymbolicLink();
  let st = lst;
  let realTarget = targetPath;
  if (isSymlink) {
    if (followCheck) {
      try {
        realTarget = await fs.promises.realpath(targetPath);
        st = await fs.promises.stat(realTarget);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") {
          return { ok: false, denied: false, notFound: true, message: `Symbolic link target does not exist for '${targetPath}'.` };
        }
        return { ok: false, denied: false, message: `Cannot resolve symbolic link '${targetPath}': ${errorMessage(error)}` };
      }
      if (!isCanonicalWithinAllowedDirs(realTarget, allowedDirs, env.home)) {
        return {
          ok: false,
          denied: true,
          message: `[DENIED] Path '${targetPath}' points outside allowedDirectories.`,
        };
      }
    }
  } else {
    try {
      realTarget = await fs.promises.realpath(targetPath);
    } catch {
      realTarget = targetPath;
    }
  }

  const isDir = st.isDirectory();
  const isFile = st.isFile();

  if (expectedKind === "file" && isDir) {
    return { ok: false, denied: false, message: `'${targetPath}' is a folder, not a file.` };
  }
  if (expectedKind === "directory" && !isDir) {
    return { ok: false, denied: false, message: `'${targetPath}' is a file, not a folder.` };
  }
  if (expectedKind === "file" && !isFile && !isSymlink) {
    return { ok: false, denied: false, message: `'${targetPath}' is not a regular file.` };
  }

  return {
    ok: true,
    targetPath,
    realTarget,
    isFile,
    isDirectory: isDir,
    isSymlink,
    size: isDir ? 0 : st.size,
    mtimeMs: st.mtimeMs,
    env,
  };
}

type DestinationInspection =
  | { readonly status: "missing" }
  | {
      readonly status: "exists";
      readonly realTarget: string;
      readonly isDirectory: boolean;
      readonly isFile: boolean;
      readonly isSymlink: boolean;
    }
  | { readonly status: "denied"; readonly message: string }
  | { readonly status: "error"; readonly message: string };

/**
 * Inspecciona una ruta de destino antes de escribir o sobrescribir:
 * - Separa `lstat` de `realpath` para que un enlace simbólico colgante (`ENOENT` en `realpath`)
 *   nunca se trate como archivo inexistente ni permita escribir a través del enlace.
 * - Rechaza con `denied` cualquier symlink saliente o irresoluble.
 */
export async function inspectDestinationTarget(
  targetPath: string,
  allowedDirs: readonly string[],
  home: string,
): Promise<DestinationInspection> {
  let lst: fs.Stats;
  try {
    lst = await fs.promises.lstat(targetPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      return { status: "missing" };
    }
    return { status: "error", message: `Cannot inspect destination '${targetPath}': ${errorMessage(error)}` };
  }

  if (lst.isSymbolicLink()) {
    let realTarget: string;
    try {
      realTarget = await fs.promises.realpath(targetPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        return {
          status: "denied",
          message: `[DENIED] Destination symbolic link '${targetPath}' is dangling and cannot be verified within allowedDirectories.`,
        };
      }
      return {
        status: "denied",
        message: `[DENIED] Destination symbolic link '${targetPath}' could not be resolved: ${errorMessage(error)}`,
      };
    }

    if (!isCanonicalWithinAllowedDirs(realTarget, allowedDirs, home)) {
      return {
        status: "denied",
        message: `[DENIED] Destination symlink '${targetPath}' points outside allowedDirectories.`,
      };
    }

    try {
      const st = await fs.promises.stat(realTarget);
      return {
        status: "exists",
        realTarget,
        isDirectory: st.isDirectory(),
        isFile: st.isFile(),
        isSymlink: true,
      };
    } catch (error) {
      return { status: "error", message: `Cannot inspect destination '${targetPath}': ${errorMessage(error)}` };
    }
  }

  let realTarget = targetPath;
  try {
    realTarget = await fs.promises.realpath(targetPath);
  } catch {
    realTarget = targetPath;
  }

  return {
    status: "exists",
    realTarget,
    isDirectory: lst.isDirectory(),
    isFile: lst.isFile(),
    isSymlink: false,
  };
}
