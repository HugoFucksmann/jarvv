/**
 * JARVIS Core — Lo que el sistema sabe de los efectos de una herramienta (el campo `effects` de una entrada del catálogo).
 *
 * Además de cómo se llama y qué ve el modelo, cada herramienta que modifica el sistema declara aquí, junto a su entrada y no en tablas aparte indexadas por nombre:
 * - `tier`: su nivel de aprobación según los argumentos (verde, amarillo o rojo; ver `policy/tiers.ts`);
 * - `disk`: qué deja en el disco y cómo se comprueba (poscondición; ver `engine/call/postcondition.ts`), o `"none"` si no deja nada que mirar;
 * - `writes`: el argumento que nombra lo que deja escrito en una ruta;
 * - `danger`: la regla de política que la equipara con el comando equivalente (ver `policy/guard.ts` y la lista negra);
 * - `egress`: sus argumentos salen a internet (datos sensibles piden confirmación);
 * - `verify`: lo que el código ya responde de la verificación de su resultado sin consultar al modelo;
 * - `output`: de dónde viene lo que devuelve (taint, doc de rediseño 08 §2): quién lo escribió y si puede salir de la PC. Obligatorio en las lecturas;
 * - `undo`: qué puede cambiar y cómo se deshace (diario, doc de rediseño 07 §4.2): una regla con los bloques de abajo, `"none"` (no se puede deshacer: sigue roja) o
 *   `"ephemeral"` (no deja estado que importe). Obligatorio, como `tier` y `disk`, en toda herramienta que modifica.
 *
 * `define.ts` exige `tier` y `disk` a toda herramienta que modifica el sistema: falta una y no compila.
 * Este módulo reúne también los bloques que esas reglas comparten (rutas absolutas, carpetas del usuario, destinos nuevos, lotes de `move_file`, destinos de una conversión,
 * archivos que ejecutan código). Sin modelos y sin acceso al disco propio: el disco entra por parámetro, así las pruebas lo inyectan.
 */

import path from "node:path";

import type { Confidentiality } from "../../ctx/index.ts";
import type { Coverage, UndoTarget } from "../../journal/types.ts";
import type { UserEnvironment } from "../../environment.ts";
import { isAnyAbsolute, isPathInsideCanonical, stripExtendedPrefix } from "../../policy/allowedDirs.ts";
import { expandedArgEntries } from "../../policy/pathArgs.ts";
import type { DiskView } from "../../types/disk.ts";
import type { ApprovalTier, RuleFinding } from "../../types/policy.ts";
import { dirnameOf } from "../filePaths.ts";

type Args = Readonly<Record<string, unknown>>;

// ───────────────────────── Tipos de las reglas ─────────────────────────

/** Cómo mira el disco una regla de nivel: inyectable para las pruebas. */
export interface TierDisk {
  exists(p: string): boolean;
  canonical?(p: string): string;
}

/** Lo que necesita la regla de nivel de una herramienta. */
export interface TierContext {
  readonly env: UserEnvironment;
  readonly disk: TierDisk;
  readonly canon: (p: string) => string;
}

export type TierRule = (args: Args, c: TierContext) => ApprovalTier;

/** Resultado de comprobar lo que una escritura dejó en el disco; `null` si no se puede comprobar (ruta relativa, referencia sin resolver) y decide el modelo. */
export type Postcondition = "met" | "unmet" | null;

export type DiskCheck = (args: Args, disk: DiskView) => Postcondition;

/** Regla de política de una herramienta: la misma clasificación que el comando equivalente. `homeDirs` son las carpetas de inicio reales. */
export type DangerRule = (args: Args, homeDirs: readonly string[]) => RuleFinding | null;

/** Lo que el código ya responde de la verificación del resultado de una herramienta, sin preguntarle al modelo. */
export interface VerifyHints {
  /** Su resultado es el dato mismo (no un extracto de un buscador ni la salida de un comando): con estado `ok` y contenido, la pregunta `ok` la responde el código. */
  readonly okIsData?: true;
  /** Si su resumen coincide, el código ya comprobó lo hecho (un agente externo verificado por diff, doc 03 §5): la llamada se aprueba sin Decisión 4. */
  readonly doneWhen?: RegExp;
  /** Si su resumen coincide, trae datos (la propia herramienta lo dice en su cabecera): la pregunta `ok` la responde el código. Si responde lo pedido lo juzga el hallazgo (ítem `gather`) o Decisión 4. */
  readonly okWhen?: RegExp;
}

/**
 * De dónde viene lo que devuelve una herramienta. `files`: lo decide el archivo que se lee (uno descargado, con la marca de internet de Windows o dentro de Descargas, es
 * `external`; el resto, `local`). Sin declararlo, una herramienta que modifica devuelve `local` (un informe de lo que hizo) y una fuera del catálogo, `external`.
 */
export interface OutputSpec {
  readonly integrity: "local" | "external" | "files";
  readonly confidentiality: Confidentiality;
}

/** Lo que una llamada puede cambiar (doc 07 §4.2). Sin rutas que mirar devuelve `null` (no hay entrada en el diario). `coverage` solo si ya se sabe que no es completa. */
export type UndoRule = (args: Args) => { readonly targets: readonly UndoTarget[]; readonly coverage?: Coverage; readonly note?: string } | null;

export interface ToolEffects {
  readonly output?: OutputSpec;
  readonly undo?: UndoRule | "none" | "ephemeral";
  readonly tier?: TierRule;
  readonly disk?: DiskCheck | "none";
  readonly writes?: string;
  readonly danger?: DangerRule;
  readonly egress?: true;
  readonly verify?: VerifyHints;
}

/** Efectos de una herramienta que modifica el sistema: el nivel, el disco y el deshacer son obligatorios. */
export interface WriteEffects extends ToolEffects {
  readonly tier: TierRule;
  readonly disk: DiskCheck | "none";
  readonly undo: UndoRule | "none" | "ephemeral";
}

/** Efectos de una herramienta de lectura: no tiene nivel ni disco, pero declara de dónde viene lo que devuelve. */
export type ReadEffects = Pick<ToolEffects, "egress" | "verify"> & { readonly output: OutputSpec };

/** Lo que devuelve una lectura de archivos: privado y, según el archivo, local o externo. */
export const FILES_OUTPUT: OutputSpec = { integrity: "files", confidentiality: "private" };
/** Lo que devuelve una consulta de esta PC (procesos, sistema, portapapeles): local y privado. */
export const LOCAL_OUTPUT: OutputSpec = { integrity: "local", confidentiality: "private" };
/** Lo que devuelve un agente externo: no confiable (leyó la web o archivos de terceros) y privado (trabajó sobre archivos del usuario). Doc 03 §4. */
export const AGENT_OUTPUT: OutputSpec = { integrity: "external", confidentiality: "private" };
/** El historial de tareas (doc 06 §5): mezcla respuestas, hallazgos de la web y lo que informó un agente, así que no es confiable; y es privado. */
export const HISTORY_OUTPUT: OutputSpec = { integrity: "external", confidentiality: "private" };
/** Lo que trae de internet: externo y público. */
export const WEB_OUTPUT: OutputSpec = { integrity: "external", confidentiality: "public" };

// ───────────────────────── Texto y rutas ─────────────────────────

/** El valor como texto recortado, o `""` si no es un texto. */
export const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** La ruta absoluta y canónica de un argumento, o `null` si no es absoluta o trae un marcador sin resolver (las herramientas nativas no aceptan rutas relativas: queda en amarillo). */
export function absolute(value: unknown, canon: (p: string) => string): string | null {
  if (typeof value !== "string") return null;
  const p = stripExtendedPrefix(value);
  if (p === "" || p.includes("{{") || p.includes("\0")) return null;
  return isAnyAbsolute(p) ? canon(p) : null;
}

/** ¿La ruta está dentro de una carpeta del usuario (inicio, escritorio, documentos, descargas)? */
export function underUserFolder(p: string, env: UserEnvironment, canon: (target: string) => string): boolean {
  return [env.home, env.desktop, env.documents, env.downloads].some(
    (f) => typeof f === "string" && f !== "" && isPathInsideCanonical(canon(f), p),
  );
}

/** Una ruta ya existe en el disco; se mira la forma escrita y la resuelta (el disco inyectable de las pruebas solo conoce una de las dos). */
export const existsAt = (disk: TierDisk, resolved: string, raw: string): boolean => disk.exists(resolved) || (raw !== "" && disk.exists(raw));

/** El archivo o carpeta nuevo va dentro de las carpetas del usuario y la carpeta que lo contendrá existe (o la herramienta la crea). */
export function newTargetTier(raw: string, c: TierContext, createsParents = false): ApprovalTier {
  const target = absolute(raw, c.canon);
  if (target === null || !underUserFolder(target, c.env, c.canon)) return "yellow";
  if (existsAt(c.disk, target, raw)) return "red";
  const parentExists = existsAt(c.disk, dirnameOf(target), dirnameOf(raw)) || createsParents;
  return parentExists ? "green" : "yellow"; // sin la carpeta contenedora la escritura falla: no es verde
}

/** Los pares `{ source, destination }` de `items` (`move_file`), o `null` si falta alguno o el lote está mal formado. */
export function movePairs(args: Args): Array<{ source: string; destination: string }> | null {
  if (!Array.isArray(args.items) || args.items.length === 0) return null;
  const out: Array<{ source: string; destination: string }> = [];
  for (const item of args.items) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return null;
    const pair = item as Record<string, unknown>;
    const source = str(pair.source);
    const destination = str(pair.destination);
    if (source === "" || destination === "") return null;
    out.push({ source, destination });
  }
  return out;
}

/** Destino de una conversión: el pedido, o el origen con la extensión nueva (como lo deduce la herramienta). `""` si no se puede saber. */
export function convertDestination(args: Args): string {
  const explicit = str(args.destination);
  if (explicit !== "") return explicit;
  const source = str(args.source);
  const format = str(args.format).replace(/^\./, "");
  if (source === "" || format === "") return "";
  const dot = source.search(/\.[^\\/.]*$/);
  return `${dot === -1 ? source : source.slice(0, dot)}.${format}`;
}

/** El valor es una ruta absoluta, sin marcadores `{{…}}` sin resolver (la forma que usa el disco del sistema operativo). */
export function diskPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const p = value.trim();
  if (p === "" || p.includes("{{") || p.includes("\0")) return null;
  return path.isAbsolute(p) ? p : null;
}

// ───────────────────────── Reglas de peligro ─────────────────────────

/** Extensiones de archivos que ejecutan código (o lo cargan) al abrirlos. */
const CODE_EXTENSIONS = new Set([
  "exe", "dll", "sys", "scr", "msi", "msp", "com", "bat", "cmd", "ps1", "psm1", "vbs", "vbe", "wsf", "js", "jse", "hta", "jar", "lnk", "reg", "cpl", "sh",
]);

/** Alias de carpetas del usuario que aceptan las tools de archivos: nombrar uno entero como destino de un borrado es borrar una carpeta personal. */
export const USER_ALIASES = /^(?:home|desktop|documents|downloads|~)[\\/]*$/i;

export const finding = (tier: RuleFinding["tier"], id: string, reason: string): RuleFinding => ({ tier, id, reason });

const extensionOf = (value: string): string => {
  const clean = value.split(/[?#]/)[0].replace(/[\\/]+$/, "");
  const name = clean.slice(Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\")) + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
};

/** ¿Alguno de los nombres es un archivo que ejecuta código? */
export const namesCode = (names: readonly string[]): boolean => names.some((n) => CODE_EXTENSIONS.has(extensionOf(n)));

/** Cómo cuenta una herramienta lo que escribe, además de `destination` y `filename`, que valen siempre. */
interface WritesCodeOptions {
  /** `path` también es lo que se escribe (`write_file`, `edit_file`). */
  readonly pathIsTarget?: true;
  /** El `format` de la conversión da el nombre del resultado (`convert_file`). */
  readonly convertFormat?: true;
  /** Una extracción no se mira: los nombres de lo que sale del zip no se ven antes de extraer (`archive_files`). */
  readonly skipExtract?: true;
}

/** Destinos que una escritura deja en el disco, de cualquier forma de pedirla (`path`, `destination`, `items`, `filename`, y el `format` de una conversión). */
function writtenTargets(args: Args, o: WritesCodeOptions): string[] {
  const out: string[] = [];
  for (const [key, value] of expandedArgEntries(args)) {
    if (typeof value !== "string") continue;
    if (key === "destination" || key === "filename") out.push(value);
    else if (key === "path" && o.pathIsTarget) out.push(value);
  }
  if (o.convertFormat) {
    const format = str(args.format).replace(/^\./, "");
    if (format !== "") out.push(`resultado.${format}`);
  }
  return out;
}

/** Escribir, copiar, mover, extraer o convertir hacia un archivo ejecutable o un script (código que después alguien puede ejecutar). */
export const writesCode = (o: WritesCodeOptions = {}): DangerRule => (args) => {
  if (o.skipExtract && str(args.action) === "extract") return null;
  return namesCode(writtenTargets(args, o))
    ? finding("sensitive", "write-executable", "Writing an executable or a script creates code that can be run later.")
    : null;
};

// ───────────────────────── Bloques del deshacer (doc 07 §4.2) ─────────────────────────

/** Las rutas de `keys` se crean, se pisan o se borran enteras: se copia lo que había (o se borra lo creado). */
export const undoReplace =
  (...keys: string[]): UndoRule =>
  (args) => {
    const targets = keys.map((k) => str(args[k])).filter((p) => p !== "").map((p): UndoTarget => ({ kind: "path", path: p, role: "replace" }));
    return targets.length === 0 ? null : { targets };
  };

/** Se crea una carpeta: si no existía, se borra mientras siga vacía. */
export const undoFolder =
  (key: string): UndoRule =>
  (args) => {
    const p = str(args[key]);
    return p === "" ? null : { targets: [{ kind: "path", path: p, role: "folder" }] };
  };

/** Cada par de `items` se mueve de vuelta (y se restaura lo que el destino pisó). */
export const undoMove: UndoRule = (args) => {
  const pairs = movePairs(args);
  return pairs === null ? null : { targets: pairs.map((p): UndoTarget => ({ kind: "move", from: p.source, to: p.destination })) };
};

/** Un ajuste de la PC: se lee antes de cambiarlo. Leerlo no deja nada que deshacer. */
export const undoSetting: UndoRule = (args) => (str(args.action) === "set" && str(args.setting) !== "" ? { targets: [{ kind: "setting", name: str(args.setting) }] } : null);

/** El portapapeles: se guarda el texto anterior. Leerlo no deja nada que deshacer. */
export const undoClipboard: UndoRule = (args) => (str(args.action) === "write" ? { targets: [{ kind: "clipboard" }] } : null);

/** Un comando que modifica: se copian las rutas que el análisis de PowerShell resuelve, y nunca se promete completo (doc 07 §4.4). */
export const undoCommand: UndoRule = (args) => {
  const command = str(args.command);
  return command === "" || args.pid !== undefined ? null : { targets: [{ kind: "command", command }], coverage: "partial", note: "un comando puede tocar lo que el análisis no ve" };
};
