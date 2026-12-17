/** Alias del usuario (`home`, `desktop`…), carpetas redirigidas y raíces protegidas. */

import path from "node:path";
import type { UserEnvironment } from "../../environment.ts";
import { canonicalPath, stripExtendedPrefix } from "../../policy/allowedDirs.ts";
import { isPathArgKey, PATH_LIST_KEY } from "../../policy/pathArgs.ts";
import { isCanonicalDescendant } from "./pathUtils.ts";

export const KNOWN_ALIASES = ["home", "desktop", "documents", "downloads"] as const;

type KnownAlias = (typeof KNOWN_ALIASES)[number];

/** `alias` solo, o `alias` seguido de una subruta con `\` o `/` (`desktop\Archivos\Docs`). El alias no distingue mayúsculas. */
const ALIAS_PATH = /^(home|desktop|documents|downloads)(?:[\\/]+(.*))?$/i;

/**
 * Resuelve un alias de carpeta del usuario, solo (`desktop`) o con una subruta (`desktop\Archivos`). La subruta se une a la carpeta real del alias con las reglas de la plataforma del
 * usuario (la carpeta puede estar redirigida, p. ej. OneDrive, y no es `home\Desktop`). Un `..` se normaliza al unir; los controles de `allowedDirectories` y del Guard se aplican después
 * sobre la ruta ya resuelta.
 */
export function resolveAlias(
  raw: string,
  env: UserEnvironment,
): { readonly found: true; readonly path: string } | { readonly found: false; readonly missingAlias?: KnownAlias } {
  const match = ALIAS_PATH.exec(raw.trim());
  if (match === null) return { found: false };
  const alias = match[1].toLowerCase() as KnownAlias;
  const root = env[alias];
  if (!root) return { found: false, missingAlias: alias };
  const rest = (match[2] ?? "").trim();
  if (rest === "") return { found: true, path: root };
  return { found: true, path: (env.platform === "windows" ? path.win32 : path.posix).join(root, rest) };
}

/** `raw` con el alias (solo o con subruta) reemplazado por la ruta real; el mismo texto si no es un alias o la carpeta no existe en este entorno. */
export function expandAliasPath(raw: string, env: UserEnvironment): string {
  const resolved = resolveAlias(raw, env);
  return resolved.found ? resolved.path : raw;
}

/**
 * Los argumentos de una herramienta con cada ruta que empieza por un alias ya expandida (`path`, `source`, `destination`…, las listas `paths` y `sources` y los pares de `items`; las
 * claves son las de `policy/pathArgs.ts`). Se hace UNA vez, al preparar la llamada, y desde ahí el Guard, el pre-chequeo, `allowedDirectories`, la aprobación y la herramienta ven la misma
 * ruta absoluta: sin esto el Guard resolvía `desktop\x` contra la carpeta del proyecto (protegida) y la herramienta lo rechazaba por no ser absoluta.
 */
export function expandPathAliases(args: Readonly<Record<string, unknown>>, env: UserEnvironment): Record<string, unknown> {
  return mapPathValues(args, (value) => expandAliasPath(value, env));
}

/** Los argumentos con `fn` aplicada a cada valor que es una ruta (las claves de `policy/pathArgs.ts`, las listas `paths` y `sources` y los pares de `items`); lo demás queda igual. */
function mapPathValues(args: Readonly<Record<string, unknown>>, fn: (value: string) => string): Record<string, unknown> {
  const map = (value: unknown): unknown => (typeof value === "string" ? fn(value) : value);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    const k = key.toLowerCase();
    if (isPathArgKey(k)) out[key] = map(value);
    else if ((k === PATH_LIST_KEY || k === "sources") && Array.isArray(value)) out[key] = value.map(map);
    else if (k === "items" && Array.isArray(value)) {
      out[key] = value.map((item) =>
        item !== null && typeof item === "object" && !Array.isArray(item)
          ? Object.fromEntries(Object.entries(item).map(([ik, iv]) => [ik, isPathArgKey(ik) ? map(iv) : iv]))
          : item,
      );
    } else out[key] = value;
  }
  return out;
}

/** Nombre en disco de cada carpeta conocida en una instalación estándar de Windows, bajo la carpeta personal. */
const STANDARD_FOLDER_NAMES = { desktop: "Desktop", documents: "Documents", downloads: "Downloads" } as const;

/** Inicio de ruta que equivale a la carpeta personal: `~`, `$env:USERPROFILE`, `$HOME`, `%USERPROFILE%`. Se reemplaza por la carpeta real antes de comparar. */
const HOME_FORM = /^(?:\$env:userprofile|\$env:home|\$home|\$\{home\}|%userprofile%|%homepath%|~)(?=[\\/]|$)/i;

/** Minúsculas, solo `\` y sin separadores repetidos ni final: la forma en que Windows compara rutas. */
const windowsKey = (p: string): string => p.replace(/[\\/]+/g, "\\").replace(/\\$/, "").toLowerCase();

/**
 * Las carpetas conocidas que en esta PC NO están en su lugar estándar (`home\Desktop`, `home\Documents`, `home\Downloads`), sino redirigidas: con la copia de seguridad de
 * OneDrive, Escritorio y Documentos pasan a `C:\Users\<usuario>\OneDrive\...`. `[]` fuera de Windows o si ninguna está redirigida. Las rutas reales las consulta
 * `getUserEnvironment` al arrancar (el shell de Windows sabe dónde está cada una).
 */
export function redirectedFolders(env: UserEnvironment): { readonly standard: string; readonly real: string }[] {
  if (env.platform !== "windows" || !env.home) return [];
  const out: { standard: string; real: string }[] = [];
  for (const key of Object.keys(STANDARD_FOLDER_NAMES) as (keyof typeof STANDARD_FOLDER_NAMES)[]) {
    const real = env[key];
    if (!real) continue;
    const standard = path.win32.join(env.home, STANDARD_FOLDER_NAMES[key]);
    if (windowsKey(real) !== windowsKey(standard)) out.push({ standard, real });
  }
  return out;
}

/**
 * Las rutas de los argumentos que apuntan a la ubicación ESTÁNDAR de una carpeta redirigida (`C:\Users\<usuario>\Documents\x`, también con `~\`, `$env:USERPROFILE\`
 * o `/`) pasan a la carpeta real (`C:\Users\<usuario>\OneDrive\Documentos\x`), con el resto de la subruta igual. El modelo conoce de Windows la ubicación estándar y arma esa ruta
 * aunque la carpeta del usuario esté en OneDrive; sin esto la lectura falla y la escritura cae en una carpeta vieja. Es código, no prompt: se hace una vez, con `expandPathAliases`,
 * antes del Guard y del pre-chequeo.
 *
 * Lo que el usuario escribió tal cual (`userText`: el pedido y el paso) manda: si su texto nombra la ruta estándar, esa carpeta no se redirige. Solo rutas de argumentos: el texto de un
 * comando (`command`) no se toca (las rutas reales de OneDrive suelen tener espacios y habría que cuidar las comillas). Devuelve el mismo objeto si no cambia nada.
 */
export function redirectKnownFolders(args: Readonly<Record<string, unknown>>, env: UserEnvironment, userText = ""): Record<string, unknown> {
  const redirects = redirectedFolders(env);
  if (redirects.length === 0) return args as Record<string, unknown>;
  const typed = windowsKey(userText);
  const active = redirects.filter(({ standard }) => !typed.includes(windowsKey(standard)));
  if (active.length === 0) return args as Record<string, unknown>;

  const home = env.home;
  const redirect = (raw: string): string => {
    const expanded = HOME_FORM.test(raw.trim()) ? raw.trim().replace(HOME_FORM, home) : raw;
    const key = windowsKey(expanded);
    for (const { standard, real } of active) {
      const base = windowsKey(standard);
      if (key !== base && !key.startsWith(`${base}\\`)) continue;
      // La subruta se toma del texto original (con sus mayúsculas), saltando el prefijo estándar.
      const rest = expanded.replace(/[\\/]+/g, "\\").slice(base.length).replace(/^\\+/, "");
      return rest === "" ? real : path.win32.join(real, rest);
    }
    return raw;
  };
  const out = mapPathValues(args, redirect);
  return Object.entries(out).every(([k, v]) => JSON.stringify(v) === JSON.stringify(args[k])) ? (args as Record<string, unknown>) : out;
}

/** Indica si `targetPath` coincide exactamente con una raíz del sistema o carpeta raíz del usuario (`home`, `desktop`, etc.). */
export function isProtectedUserOrSystemRoot(targetPath: string, env: UserEnvironment): boolean {
  const clean = stripExtendedPrefix(targetPath);
  if (!clean) return true;
  if (/^[A-Za-z]:\\?$/.test(clean) || clean === "/" || /^\\\\[^\\]+\\[^\\]+\\?$/.test(clean)) {
    return true;
  }
  const roots = [env.home, env.desktop, env.documents, env.downloads].filter(
    (v): v is string => typeof v === "string" && v.trim() !== "",
  );
  const targetCanon = canonicalPath(clean);
  return roots.some((root) => {
    const rootCanon = canonicalPath(root);
    return isCanonicalDescendant(targetCanon, rootCanon) && isCanonicalDescendant(rootCanon, targetCanon);
  });
}
