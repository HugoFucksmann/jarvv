/**
 * JARVIS Core — Taint: de dónde viene cada valor de una llamada (doc de rediseño 08).
 *
 * Ningún modelo toca el sistema: todo pasa por el código. Acá, sin modelos, se mira qué valores de los argumentos de una llamada salen de texto que no escribió el
 * usuario, y adónde van:
 * - **Proveniencia por coincidencia** (§3): para cada valor saliente (URLs, rutas, ejecutables, tokens largos y, en un comando, el comando entero y cada tramo) se busca en
 *   qué segmentos etiquetados de lo que la tarea sabe aparece (`collectSources`). **Gana el origen más confiable**: si el valor está en el pedido, es del usuario aunque
 *   también aparezca en una página. Un valor que no aparece en ningún lado lo inventó el modelo (`unknown`): no se marca.
 * - **Destinos** (§4): un valor solo externo en la ejecución (comando, abrir un ejecutable), la URL de una descarga, la ruta de destino de una escritura o el contenido de un
 *   archivo ejecutable sube la llamada a **rojo**; un dato privado leído (no escrito por el usuario) que sale a internet pide **confirmación obligatoria**, también con
 *   `autoMode`. Un ítem del plan nuevo (reescritura o lo que faltaba) cuyo texto sale solo de fuentes externas pone en rojo sus escrituras.
 * - **La tríada** (§4.1): con una lectura privada y una entrada externa en la misma tarea, toda salida a internet posterior pide confirmación (aprobable «siempre en
 *   esta tarea»). Cubre la paráfrasis y la codificación, que la coincidencia no ve.
 *
 * El taint no bloquea: sube el nivel o fuerza la confirmación, con el origen a la vista. No es una barrera contra un atacante decidido, sino contra el error de un modelo
 * chico frente a texto manipulador (§7).
 */

import fs from "node:fs";

import type { ArgTaint, Integrity, OutputTaint, PlanItem, TaintedValue, TaskContext } from "../../ctx/index.ts";
import type { UserEnvironment } from "../../environment.ts";
import { pathValuesOf } from "../../policy/pathArgs.ts";
import { namesCode } from "../../tools/catalog/effects.ts";
import { effectsOf, isEgressTool, isKnownTool } from "../../tools/manifest.ts";
import { normalizeText, urlsIn } from "./precheck/sources.ts";
import type { Segment } from "./precheck/types.ts";

// ───────────────────────── Etiqueta de lo que devuelve una llamada ─────────────────────────

/** ¿El archivo tiene la marca de internet de Windows (`Zone.Identifier`)? Inyectable para las pruebas. */
export type ZoneCheck = (path: string) => boolean;

/** La marca vive en un flujo alternativo de NTFS: solo existe en Windows. */
const realZoneCheck: ZoneCheck = (p) => {
  if (process.platform !== "win32") return false;
  try {
    return fs.existsSync(`${p}:Zone.Identifier`);
  } catch {
    return false;
  }
};

const DOWNLOADS_ALIAS = /^downloads(?:[\\/]|$)/i;

/** ¿La ruta está dentro de la carpeta Descargas? Comparación de texto, sin tocar el disco. */
function inDownloads(p: string, env: UserEnvironment): boolean {
  if (DOWNLOADS_ALIAS.test(p.trim())) return true;
  const downloads = env.downloads;
  if (downloads === undefined || downloads === "") return false;
  const base = normalizeText(downloads).replace(/\/+$/, "");
  const target = normalizeText(p.trim());
  return target === base || target.startsWith(`${base}/`);
}

/** De dónde viene lo que devuelve una llamada (§2): lo declara el catálogo; una lectura de archivos lo decide el archivo; fuera del catálogo, externo. */
export function outputTaintOf(provider: string, tool: string, args: Readonly<Record<string, unknown>>, env: UserEnvironment, zone: ZoneCheck = realZoneCheck): OutputTaint {
  if (!isKnownTool(provider, tool)) return { integrity: "external", confidentiality: "private", from: "uncataloged" };
  const spec = effectsOf(tool)?.output ?? { integrity: "local", confidentiality: "private" };
  if (spec.integrity !== "files") return { integrity: spec.integrity, confidentiality: spec.confidentiality, from: "catalog" };
  for (const p of pathValuesOf(args)) {
    if (inDownloads(p, env)) return { integrity: "external", confidentiality: spec.confidentiality, from: "downloads" };
    if (zone(p)) return { integrity: "external", confidentiality: spec.confidentiality, from: "zone_identifier" };
  }
  return { integrity: "local", confidentiality: spec.confidentiality, from: "catalog" };
}

// ───────────────────────── Valores salientes ─────────────────────────

const WINDOWS_PATH = /(?:[A-Za-z]:[\\/]|\\\\[^\\\s]+\\)[^\s"'<>|*?]+/g;
const EXECUTABLE = /[\w.-]+\.(?:exe|msi|ps1|psm1|bat|cmd|vbs|vbe|lnk|reg|scr|hta|jar|com)\b/gi;
const LONG_TOKEN = /[A-Za-z0-9+/=_-]{24,}/g;
/** Tramos de un comando: tuberías, `;`, `&&`, `||` y saltos de línea. */
const COMMAND_SPLIT = /\|\||&&|[|;\n]/;
/** Un tramo de comando o un texto entero cuenta como valor desde este largo (menos, coincide con cualquier cosa). */
const MIN_WHOLE = 8;

const trimTail = (value: string): string => value.replace(/[.,;:)\]}>'"]+$/, "");

/** Minúsculas, `/` como separador y espacios colapsados: así se compara contra los segmentos. */
const comparable = (text: string): string => normalizeText(text).replace(/\s+/g, " ").trim();

/** El dominio de una URL sin `www.`, o `null`. */
function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/** Valores salientes de un texto (§3). Con `whole`, también el texto entero y cada tramo (comandos). */
export function outgoingValues(text: string, whole = false): string[] {
  const out: string[] = [];
  const urls = urlsIn(text);
  out.push(...urls);
  const withoutUrls = urls.reduce((rest, url) => rest.split(url).join(" "), text);
  for (const re of [WINDOWS_PATH, EXECUTABLE]) out.push(...(withoutUrls.match(re) ?? []).map(trimTail));
  out.push(...(withoutUrls.match(LONG_TOKEN) ?? []).filter((tok) => /\d/.test(tok) && /[A-Za-z]/.test(tok)));
  if (whole) {
    const clean = text.trim();
    if (clean.length >= MIN_WHOLE) out.push(clean);
    const parts = clean.split(COMMAND_SPLIT).map((part) => part.trim());
    if (parts.length > 1) out.push(...parts.filter((part) => part.length >= MIN_WHOLE));
  }
  return [...new Set(out.filter((value) => value.length >= 4))];
}

// ───────────────────────── Proveniencia ─────────────────────────

const RANK: Readonly<Record<Integrity, number>> = { user: 0, system: 1, local: 2, external: 3 };

/** Cada segmento se normaliza una vez (una página guardada puede tener cientos de KB y se compara contra cada valor). */
const COMPARABLE = new WeakMap<Segment, string>();
function comparableOf(segment: Segment): string {
  let text = COMPARABLE.get(segment);
  if (text === undefined) {
    text = comparable(segment.text);
    COMPARABLE.set(segment, text);
  }
  return text;
}

export interface Provenance {
  /** El origen más confiable en el que aparece; `unknown` si no aparece en ninguno (lo inventó el modelo). */
  readonly integrity: Integrity | "unknown";
  /** Los segmentos de ese origen (`request`, `answer`, id de llamada…). */
  readonly origins: readonly string[];
  /** ¿Aparece en algo público (internet)? Entonces no es un dato privado que se escape. */
  readonly public: boolean;
}

/** En qué segmentos aparece un valor y cuál es el más confiable (§3). Una URL también vale por su dominio: «bajalo de python.org» respalda una URL de python.org. */
export function provenanceOf(value: string, segments: readonly Segment[]): Provenance {
  const keys = [comparable(value)];
  const host = /^https?:\/\//i.test(value) ? hostOf(value) : null;
  if (host?.includes(".")) keys.push(host);
  let best: Integrity | null = null;
  let origins: string[] = [];
  let isPublic = false;
  for (const segment of segments) {
    const text = comparableOf(segment);
    if (!keys.some((key) => key !== "" && text.includes(key))) continue;
    if (segment.confidentiality === "public") isPublic = true;
    if (best === null || RANK[segment.integrity] < RANK[best]) {
      best = segment.integrity;
      origins = [segment.origin];
    } else if (segment.integrity === best && !origins.includes(segment.origin)) {
      origins.push(segment.origin);
    }
  }
  return { integrity: best ?? "unknown", origins, public: isPublic };
}

// ───────────────────────── Destinos ─────────────────────────

type SinkKind = "exec" | "download" | "target" | "content" | "egress";

interface Sink {
  readonly kind: SinkKind;
  readonly text: string;
  /** El texto entero (y sus tramos) también es un valor: comandos y rutas. */
  readonly whole: boolean;
}

const STARTUP = /[\\/]start menu[\\/]programs[\\/]startup(?:[\\/]|$)|^shell:startup/i;

const strings = (value: unknown): string[] => (typeof value === "string" ? [value] : Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

/** Los destinos de una llamada según la herramienta (§4). */
function sinksOf(provider: string, tool: string, args: Readonly<Record<string, unknown>>, kind: "read" | "write"): Sink[] {
  const sinks: Sink[] = [];
  if (tool === "run_command") for (const command of strings(args.command)) sinks.push({ kind: "exec", text: command, whole: true });
  if (tool === "open_on_screen") {
    for (const target of strings(args.target)) if (namesCode([target])) sinks.push({ kind: "exec", text: target, whole: true });
  }
  if (tool === "download_file") for (const url of strings(args.url)) sinks.push({ kind: "download", text: url, whole: true });
  if (kind === "write" && tool !== "run_command") {
    const targets = pathValuesOf(args);
    for (const target of targets) sinks.push({ kind: "target", text: target, whole: true });
    for (const name of strings(args.filename)) sinks.push({ kind: "target", text: name, whole: true });
    // El contenido de un documento puede traer lo investigado (es lo normal); el de un archivo que ejecuta código o que arranca con Windows, no.
    if (namesCode(targets) || targets.some((t) => STARTUP.test(t))) {
      for (const key of ["content", "newText"]) for (const text of strings(args[key])) sinks.push({ kind: "content", text, whole: false });
    }
  }
  if (isEgressTool(provider, tool)) {
    for (const value of Object.values(args)) for (const text of strings(value)) sinks.push({ kind: "egress", text, whole: false });
  }
  return sinks;
}

// ───────────────────────── Veredicto ─────────────────────────

export interface TaintVerdict {
  /** Proveniencia de los argumentos que se registra con la llamada; `null` si no hay nada que marcar. */
  readonly argTaint: ArgTaint | null;
  /** Por qué la llamada sube a rojo (valores externos en un destino peligroso, o un ítem del plan marcado); `null` si no sube. */
  readonly raise: string | null;
  /** Confirmación obligatoria por salida a internet: un dato privado sale, o la tríada. `rememberable`: se puede aprobar «siempre en esta tarea» (solo la tríada). */
  readonly egress: { readonly reason: string; readonly rememberable: boolean } | null;
}

export const NO_TAINT: TaintVerdict = { argTaint: null, raise: null, egress: null };

export interface TaintInput {
  readonly ctx: TaskContext;
  readonly provider: string;
  readonly tool: string;
  readonly kind: "read" | "write";
  readonly args: Readonly<Record<string, unknown>>;
  readonly segments: readonly Segment[];
  /** El ítem del plan del paso, si lo hay. */
  readonly item?: PlanItem | null;
  /** Las carpetas del usuario: con ellas se comprueba que el destino de una escritura lo haya nombrado alguien («en el escritorio» nombra el Escritorio). */
  readonly env?: UserEnvironment;
  /** Los argumentos como los escribió el modelo, antes de resolver alias y refs («desktop/Archivos»): el destino puede estar nombrado así en el pedido. */
  readonly raw?: Readonly<Record<string, unknown>>;
  /** El destino sin nombrar ya resuelto por `authorize.ts` (con la consulta `place_named`); `null`: está nombrado. Sin él, se calcula aquí (solo la parte determinista). */
  readonly unnamed?: string | null;
}

/** Cómo se nombra un origen ante el usuario: «resultado de web_search (c3)». */
function originLabel(ctx: TaskContext, origin: string): string {
  const call = ctx.find("calls", {}).find((c) => c.id === origin);
  if (call !== undefined) return `resultado de ${call.tool} (${call.id})`;
  return origin === "thread" ? "la respuesta anterior" : origin === "session" ? "una tarea anterior" : origin;
}

const clipValue = (value: string): string => (value.length > 80 ? `${value.slice(0, 77)}…` : value);

/** ¿Hubo en la tarea una lectura privada y una entrada externa (§4.1)? Se deriva de las llamadas, sin estado nuevo. */
export function triadArmed(ctx: TaskContext): boolean {
  const done = ctx.find("calls", {}).filter((c) => c.status === "ok" && c.taint !== null);
  return done.some((c) => c.kind === "read" && c.taint?.confidentiality === "private") && done.some((c) => c.taint?.integrity === "external");
}

/** Un ítem nuevo del plan (reescritura o lo que faltaba) cuyo texto sale solo de fuentes externas: sus escrituras van a rojo (§4, «Plan»). */
function taintedItem(item: PlanItem | null | undefined, segments: readonly Segment[]): TaintedValue | null {
  if (item === null || item === undefined || (item.origin.by !== "rewrite" && item.origin.by !== "missing")) return null;
  for (const value of outgoingValues(item.goal)) {
    const prov = provenanceOf(value, segments);
    if (prov.integrity === "external") return { value, origins: [...prov.origins] };
  }
  return null;
}

// ───────────────────────── Destino sin nombrar ─────────────────────────

/** Los alias de ruta de las herramientas propias (`tools/paths/resolve.ts`), solos o con una subruta de un nivel («desktop/nota.txt»): son sintaxis, no idioma. */
const USER_ALIAS = /^(?:desktop|documents|downloads)(?:[\\/][^\\/]+)?$/i;

/** La carpeta que contiene una ruta (texto, sin tocar el disco); `null` si no tiene. */
const parentOf = (p: string): string | null => {
  const trimmed = p.trim().replace(/[\\/]+$/, "");
  const cut = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  return cut > 0 ? trimmed.slice(0, cut) : null;
};

const sameFolder = (a: string, b: string | undefined): boolean =>
  b !== undefined && b !== "" && normalizeText(a).replace(/\/+$/, "") === normalizeText(b).replace(/\/+$/, "");

/** ¿La ruta es esa carpeta o está dentro de ella? */
export const insideFolder = (p: string, folder: string | undefined): boolean => {
  if (folder === undefined || folder === "") return false;
  const base = normalizeText(folder).replace(/\/+$/, "");
  const target = normalizeText(p).replace(/\/+$/, "");
  return target === base || target.startsWith(`${base}/`);
};

/**
 * El destino de una escritura que nadie nombró: ni la ruta ni su carpeta aparecen en el pedido, las respuestas del usuario, la memoria, la tarea anterior encadenada o
 * lo que devolvieron las llamadas de esta tarea. Es la parte determinista: si el pedido nombra el lugar con otras palabras («en el escritorio»), lo decide después el modelo
 * de decisión (`place_named`, en `authorize.ts`), sin listas de palabras por idioma. Que aparezca solo en tareas viejas de la sesión no
 * alcanza: en la corrida real del 2026-12-17, «guardá el texto en un archivo» escribió (pisando) en la carpeta de otra tarea sin preguntar; y el 2026-12-14 «renombrá el
 * archivo de notas» movió archivos de otro proyecto. Una descarga sin carpeta va a Descargas, que es donde va siempre. `null` si el destino está nombrado.
 */
function unnamedTarget(
  tool: string,
  args: Readonly<Record<string, unknown>>,
  segments: readonly Segment[],
  request: string,
  env: UserEnvironment,
  raw: Readonly<Record<string, unknown>> = {},
): string | null {
  const named = segments.filter((s) => s.origin !== "session");
  const roots = [env.home, env.desktop, env.documents, env.downloads];
  const requested = normalizeText(request);
  // Como lo escribió el modelo: si alguno de esos destinos está nombrado, la escritura también.
  if (pathValuesOf(raw).some((r) => provenanceOf(r, named).integrity !== "unknown" || (parentOf(r) !== null && provenanceOf(parentOf(r) as string, named).integrity !== "unknown"))) return null;
  for (const target of pathValuesOf(args)) {
    if (provenanceOf(target, named).integrity !== "unknown") continue;
    const folder = parentOf(target);
    // El lugar por defecto (una carpeta del usuario, o el alias «downloads»), o un archivo que el pedido nombra («Crear a.txt»): no es el lugar de otra cosa.
    if (USER_ALIAS.test(target.trim()) || roots.some((r) => sameFolder(target, r) || (folder !== null && sameFolder(folder, r)))) continue;
    const base = normalizeText(target).split("/").pop() ?? "";
    if (base.includes(".") && base.length > 2 && requested.includes(base)) continue;
    if (folder !== null && provenanceOf(folder, named).integrity !== "unknown") continue;
    if (tool === "download_file" && folder !== null && sameFolder(folder, env.downloads)) continue;
    return target;
  }
  return null;
}

/**
 * El destino sin nombrar de una escritura (`unnamedTarget`) con lo que la llamada tiene a mano. La instrucción de un ítem del plan inicial, del usuario o de una plantilla
 * sale del pedido (o la escribió él) y nombra lo mismo; la de una reescritura o de «lo que faltaba» la escribió el modelo con lo que vio, y no cuenta. Sin segmentos
 * (no se pudo reunir de dónde viene nada) o en un comando, `null`.
 */
export function unnamedWriteTarget(input: TaintInput & { readonly env: UserEnvironment }): string | null {
  const { ctx, tool, kind, args, segments, item, env, raw } = input;
  if (kind !== "write" || segments.length === 0 || tool === "run_command") return null;
  const fromRequest = item !== null && item !== undefined && ["initial", "literal", "user", "template"].includes(item.origin.by);
  const sources = fromRequest ? [...segments, { text: normalizeText(item.goal), integrity: "user" as const, confidentiality: "private" as const, origin: "item" }] : segments;
  return unnamedTarget(tool, args, sources, ctx.task.request, env, raw);
}

/** El taint de una llamada: qué marcar, si sube a rojo y si su salida a internet pide confirmación. */
export function assessTaint(input: TaintInput): TaintVerdict {
  const { ctx, provider, tool, kind, args, segments } = input;
  const external = new Map<string, TaintedValue>();
  const leaked = new Map<string, TaintedValue>();
  const sinks = sinksOf(provider, tool, args, kind);
  let raiseSink: SinkKind | null = null;
  for (const sink of sinks) {
    for (const value of outgoingValues(sink.text, sink.whole)) {
      const prov = provenanceOf(value, segments);
      if (sink.kind === "egress") {
        // Un dato que la tarea leyó de esta PC y que no escribió el usuario ni está en internet.
        if ((prov.integrity === "local" || prov.integrity === "system") && !prov.public) leaked.set(value, { value, origins: [...prov.origins] });
      } else if (prov.integrity === "external") {
        external.set(value, { value, origins: [...prov.origins] });
        raiseSink ??= sink.kind;
      }
    }
  }

  const item = kind === "write" ? taintedItem(input.item, segments) : null;
  let raise: string | null = null;
  const first = [...external.values()][0];
  if (first !== undefined) {
    const where = first.origins.map((o) => originLabel(ctx, o)).join(", ");
    const what = raiseSink === "exec" ? "El comando contiene" : raiseSink === "download" ? "La dirección de la descarga es" : raiseSink === "content" ? "El contenido del archivo ejecutable contiene" : "La ruta de destino contiene";
    raise = `${what} texto que salió solo de ${where}: «${clipValue(first.value)}».`;
  } else if (item !== null) {
    raise = `El paso sale de un ítem del plan escrito con texto de ${item.origins.map((o) => originLabel(ctx, o)).join(", ")}: «${clipValue(item.value)}».`;
  } else if (kind === "write" && (input.unnamed !== undefined || input.env !== undefined)) {
    const unnamed = input.unnamed !== undefined ? input.unnamed : unnamedWriteTarget(input as TaintInput & { readonly env: UserEnvironment });
    if (unnamed !== null) raise = `El pedido no dice dónde escribir y la tarea eligió el lugar: «${clipValue(unnamed)}».`;
  }

  let egress: TaintVerdict["egress"] = null;
  const leak = [...leaked.values()][0];
  if (leak !== undefined) {
    egress = { reason: `Sale a internet un dato leído de esta PC (${leak.origins.map((o) => originLabel(ctx, o)).join(", ")}): «${clipValue(leak.value)}».`, rememberable: false };
  } else if (sinks.some((s) => s.kind === "egress") && triadArmed(ctx)) {
    egress = { reason: "La tarea leyó datos privados y también contenido de internet: toda salida a internet se confirma, con lo que se envía a la vista.", rememberable: true };
  }

  const values = (map: Map<string, TaintedValue>): TaintedValue[] => [...map.values()].slice(0, 8);
  const marked = external.size > 0 || leaked.size > 0 || item !== null;
  const argTaint: ArgTaint | null = marked ? { external: item !== null && external.size === 0 ? [item] : values(external), private: values(leaked) } : null;
  return { argTaint, raise, egress };
}
