/** Piezas comunes de las preguntas de decisión: tipos, bloques de estado y textos de ruta. */

import type { ArgsReview, DecisionAttempt, DecisionFrame } from "../../contracts.ts";
import type { DecisionQuestion } from "../../types/decision.ts";
import type { ExecutableRoute } from "../../types/routes.ts";

export interface DecisionInput {
  state: string;
  questions: Record<string, DecisionQuestion>;
}

/** Un lote de fragmentos de texto ajeno que `FragmentJudge.score` puntúa contra una pregunta (`web_search`). */
export interface FragmentJudgeInput {
  /** La pregunta o necesidad que los fragmentos deberían responder. */
  need: string;
  fragments: readonly string[];
}

// ───────────────────────── Decisión 1 y 2 desde `forRoute` ─────────────────────────

export const listBlock = (title: string, lines: readonly string[]): string | null =>
  lines.length === 0 ? null : `${title}:\n${lines.map((l) => `- ${l}`).join("\n")}`;

/**
 * Estado común de Decisión 1 y 2: las líneas ya vienen saneadas y recortadas a los topes de `BUDGET.caps` (`engine/shared/decisionInputs.ts`).
 * Las secciones vacías se omiten.
 */
export const frameLines = (frame: DecisionFrame): (string | null)[] => [
  frame.step === null ? null : `Step: ${frame.step}`,
  listBlock("Done", frame.done),
  listBlock("Attempts not approved", frame.attempts.map((a) => a.text)),
  listBlock("User input", frame.userInput),
  listBlock("Environment", frame.env),
];

/**
 * Opciones de la revisión de argumentos, tipadas contra `ARGS_REVIEWS`: una opción nueva sin texto no compila. Salvo
 * `approved`, cada opción es el `status` con que se registra la llamada; `info_missing` es además lo que hace que el paso le
 * pregunte al usuario. Textos cortos de la variante args_review_compact_history (eval 2026-11-09: 72,9 % vs 62,5 % de la versión
 * larga anterior en args_review_16_cases/gemai/gemaiL; con los textos largos y el mismo estado compacto cae a 58,3 %).
 */
export const REVIEW_OPTIONS: Record<ArgsReview, string> = {
  approved: "Arguments are valid, logical, and safe for this action.",

  args_invalid: "Malformed syntax, invalid paths, dangerous commands, or fabricated values.",

  info_missing: "Required information or credentials must be requested from user.",
};

/** Si el último intento con esa clave (ruta o herramienta) falló. */
export const lastFailedBy = (attempts: readonly DecisionAttempt[], key: (a: DecisionAttempt) => string): Map<string, boolean> => {
  const m = new Map<string, boolean>();
  for (const a of attempts) m.set(key(a), a.failed);
  return m;
};

/**
 * Pasos que piden mover o renombrar (español e inglés). Solo a ellos D4 les suma "A copy is not a move.": sin esa condición la frase subía `cumple` en casos ajenos
 * (eval 2026-11-12: la frase sin condición dio -3 casos en 164 ajenos; con la condición, 0 regresiones; en los 8 casos de copiar y mover, de 2/8 a 5/8).
 */
export const MOVE_STEP = /\b(mov[eéi]|mover|renombr|pas[aá]|move|rename)/i;

/**
 * Pregunta de Decisión 1. Con "Which route should handle the next action?" las solicitudes con "en la terminal" y un comando llegaban a `files` (10/16 acertadas); con esta
 * pregunta y la regla de seguir lo que el paso diga sobre dónde o cómo hacerlo, más la línea `Request` (el primer pendiente suele perder esa pista), la cadena solicitud -> pending -> D1
 * acertó 23/26 de las solicitudes con terminal explícita contra 11/26 (eval/exp/select_tools.ts, 82 solicitudes: 77 contra 61). Costo medido: 3 a 4 casos de los 32 de
 * route_16_cases y route_gemai (ambiguos: "últimas 80 líneas del log", "rastreá archivos .gz > 100MB") y una búsqueda de CVE que pasa a terminal.
 */
export const ROUTE_QUESTION =
  "Where should this step run? If the step says where or how to do it (the terminal, a command, the web, a file path), follow it.";

/**
 * Encabezado del estado de Decisión 1: dice qué es cada línea. El modelo de decisión no tiene prompt de sistema (el payload es `state` y `questions`) y, sin esto, la
 * solicitud completa (que habla de escribir un archivo) arrastraba a `files_write` pasos de buscar o leer. Variantes `route_header` y `route_obj_crit` del eval
 * (`eval/variants/route/`, datasets `route_done_1..5` más los 468 casos de `route_*`).
 */
export const ROUTE_HEADER =
  "You route ONE step of a larger task. The full request is only background. The already done list is finished work. Choose the route for the current step only.";

/**
 * Criterios de Decisión 1: cada ruta descrita por el OBJETO sobre el que actúa el paso (un archivo del disco, la PC y su estado, la reproducción, la información en línea, un
 * comando), en lugar de por los verbos de sus herramientas. Los verbos se repetían entre rutas («read», «list», «query») y el modelo elegía por la palabra; el objeto es una
 * propiedad del paso que se puede responder en cualquier caso. Sin ejemplos. Tipado contra `ExecutableRoute`: una ruta nueva sin texto no compila.
 * Medido (eval 2026-11-28, `route_obj_crit` contra `prod`): 91,0 % contra 74,0 % en los 100 casos de `route_done_1..5` (3 repeticiones, 19 mejoras y 2 regresiones). El criterio de cada
 * herramienta no está acá: es el `prompt.criterion` de su entrada en `tools/catalog/<ruta>.ts`.
 */
export const ROUTE_OBJECTS: Record<ExecutableRoute, string> = {
  terminal: "A command, script or program to run, or data to compute by running one (count, group, compare, parse) when it is not already in a file; or the PC and its state: hardware, OS, disks, services, processes, ports, network, time, settings, power, clipboard; or opening an app, URL or path on screen.",
  files_read: "Files or folders on disk, only to find, list, search inside or read them; or what JARVIS did in earlier tasks. Also to sum, count or compare data already in a file. Never to create, change or save files.",
  files_write: "Files or folders on disk, to create, edit, copy, move, rename, delete, compress or convert them.",
  multimedia: "Audio and video playback: play, pause, skip, seek, volume, and what is playing now.",
  web: "Information that lives online: search the web, read web pages, or download from a URL.",
  agents: "A code project to change or a long investigation with a report, handed to an external agent.",
};

/**
 * Lo hecho, en una lista breve para Decisión 1: `ruta/herramienta` de cada llamada aprobada, sin repetir y las últimas 5. D1 solo necesita saber qué rutas ya se usaron; la línea completa
 * de cada llamada (ids, tipo, veredicto) era ruido. Las líneas son las de `lineText` (`engine/shared/decisionInputs.ts`: `c1 s1 files_write/write_file write ok …`); el test `route_request.test.ts` ata el formato.
 */
export function briefDone(done: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const line of done) {
    const m = /\b([a-z_]+\/[a-z_]+)\b/.exec(line);
    if (m?.[1] !== undefined) {
      seen.delete(m[1]);
      seen.add(m[1]);
    }
  }
  return [...seen].slice(-5);
}

/** Niveles de la pregunta `score` del libro de requisitos, del peor al mejor (el 0 y el 1 son «no está»; desde el 2, «está en parte»). */
export const DELIVERED_LEVELS = [
  "Missing, or only a placeholder, a note that it is pending, or a promise to add it later.",
  "Only mentioned or named, with no real information.",
  "Partly covered with real information.",
  "Mostly covered with real information.",
  "Fully covered with real information.",
] as const;
