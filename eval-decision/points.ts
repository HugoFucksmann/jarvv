/**
 * eval-decision/points.ts — El contrato de ROOT en cada punto de decisión: opciones, señales, zonas y cómo decide.
 *
 * Las zonas y los costos se leen de `src/core/decisionPoints.ts` (que lee `thresholds.ts`): si ROOT cambia un umbral, el eval mide con el nuevo sin tocar nada acá.
 * La forma de decidir copia la del motor (`firstQueryKind`, `reviewOutcome`, `verdictOf`, la elección de ruta y herramienta) y los tests la atan a esas funciones.
 *
 * Los puntos de sesión (`is_answer`, `message_route`) no quedan en las trazas de tarea: sus casos reales salen de entradas (`data/real/inputs/`, `synth`).
 */

import { type BandAction, DECISION_POINTS, type DecisionPointId } from "../src/core/decisionPoints.ts";
import { isStatusQuestion } from "../src/core/session/router.ts";
import { THRESHOLDS } from "../src/core/thresholds.ts";
import type { Answers, Case, InBand, Point, PointId, Signals, Zone, Zones } from "./types.ts";

// ───────────────────────── Zonas y costos desde src ─────────────────────────

function zoneFromSrc(id: DecisionPointId): Zone {
  const p = DECISION_POINTS[id];
  const band = p.inBand as BandAction;
  const inBand: InBand =
    band.kind === "side" ? band.value : band.kind === "report" ? "accept" : "doubt";
  return { accept: p.zones.accept, reject: p.zones.reject, inBand };
}

const COST = { high: 3, low: 1 } as const;

/** Costo de un error en un punto sí/no: aceptar lo que no era (`falseAccept`) o rechazar lo que era (`falseReject`). */
function binaryCost(id: DecisionPointId, falseAccept: boolean): number {
  const c = DECISION_POINTS[id].cost;
  return COST[falseAccept ? c.falseAccept : c.falseReject];
}

export type Verdict = "accept" | "reject" | "doubt";

/** Lo mismo que `judge` de `decisionPoints.ts`, con la zona que trae la receta. Una señal que no es un número finito se rechaza. */
export function verdictOf(p: number, z: Zone): Verdict {
  if (!Number.isFinite(p)) return "reject";
  if (p >= z.accept) return "accept";
  if (p < z.reject) return "reject";
  return z.inBand;
}

// ───────────────────────── Lectura de respuestas ─────────────────────────

function choiceProbs(a: Answers, key: string): Readonly<Record<string, number>> {
  const ans = a[key];
  return ans !== undefined && ans.type !== "noul" ? ans.probabilities : {};
}

function noulOf(a: Answers, key: string): number {
  const ans = a[key];
  return ans !== undefined && ans.type === "noul" ? ans.noul : Number.NaN;
}

/** La opción más probable; con empate, la primera de `options`. */
export function argmax(s: Signals, options: readonly string[]): string {
  let best = options[0];
  for (const o of options) if ((s[o] ?? -1) > (s[best] ?? -1)) best = o;
  return best;
}

// ───────────────────────── Puntos ─────────────────────────

/** Un punto sí/no: una señal, una zona de `src` y dos etiquetas. `doubt` es la salida de la zona de duda si el punto escala. */
function binaryPoint(spec: {
  id: PointId;
  about: string;
  src: DecisionPointId;
  question: string;
  yes: string;
  no: string;
  doubt?: string;
  /** La señal a partir de la respuesta; por defecto, el `noul` de la pregunta. */
  read?: (a: Answers, c: Case) => number;
}): Point {
  const signal = spec.question;
  const read = spec.read ?? ((a: Answers) => noulOf(a, spec.question));
  const doubt = spec.doubt ?? "doubt";
  return {
    id: spec.id,
    about: spec.about,
    labels: () => [spec.yes, spec.no],
    signals: () => [signal],
    zones: { [signal]: zoneFromSrc(spec.src) },
    prodSignals: (a, c) => ({ [signal]: read(a, c) }),
    decide: (s, z) => {
      const v = verdictOf(s[signal], z[signal]);
      return v === "accept" ? spec.yes : v === "reject" ? spec.no : doubt;
    },
    doubtOutcomes: [doubt],
    cost: (want, got) => (want === got ? 0 : got === spec.yes ? binaryCost(spec.src, true) : binaryCost(spec.src, false)),
  };
}

/** Un punto que elige la opción más probable entre las ofrecidas (D1, D2). */
function choicePoint(id: PointId, about: string, question: string): Point {
  return {
    id,
    about,
    labels: (c) => c.options,
    signals: (c) => c.options,
    zones: {},
    prodSignals: (a, c) => {
      const p = choiceProbs(a, question);
      return Object.fromEntries(c.options.map((o) => [o, p[o] ?? 0]));
    },
    decide: (s, _z, c) => argmax(s, c.options),
    doubtOutcomes: [],
    cost: (want, got) => (want === got ? 0 : 1),
  };
}

const firstQuery: Point = {
  id: "first_query",
  about: "D0: ¿charla, una acción o varias?",
  labels: () => ["chat", "single", "multi"],
  signals: () => ["chat", "multi"],
  zones: { chat: zoneFromSrc("first_query_chat"), multi: zoneFromSrc("first_query_multi") },
  prodSignals: (a) => ({ chat: choiceProbs(a, "kind").chat ?? Number.NaN, multi: noulOf(a, "multi") }),
  // `firstQueryKind` (src/core/types/firstQuery.ts): charla si acepta `chat`; si no, varias si acepta `multi`; si no, una.
  decide: (s, z) => (verdictOf(s.chat, z.chat) === "accept" ? "chat" : verdictOf(s.multi, z.multi) === "accept" ? "multi" : "single"),
  doubtOutcomes: [],
  cost: (want, got) => {
    if (want === got) return 0;
    if (got === "chat") return binaryCost("first_query_chat", true);
    if (want === "chat") return binaryCost("first_query_chat", false);
    return binaryCost("first_query_multi", got === "multi");
  },
};

/** Las cuatro salidas de `routeMessage` (session/router.ts) con una tarea en curso que no espera respuesta. */
export const MESSAGE_ROUTES = ["correction", "status", "chat", "new_request"] as const;

/** El mensaje del usuario dentro del estado que arma `buildMessageRoute`. */
const messageOf = (c: Case): string => c.state.match(/^New user message: ([\s\S]*)$/m)?.[1]?.trim() ?? "";

/**
 * `routeRunning` (session/router.ts): las preguntas cortas de estado van a `status` por código, sin consultar al modelo; si no, la opción más probable, salvo que la
 * segunda quede a menos de `messageRouteMargin`: entonces se pregunta al usuario (`clarify`). Sin zonas: el margen es de toda la elección, no de una señal.
 */
const messageRoute: Point = {
  id: "message_route",
  about: "Sesión: con una tarea en curso, ¿el mensaje la corrige, pregunta cómo va, es charla o es un pedido nuevo?",
  labels: () => MESSAGE_ROUTES,
  signals: () => MESSAGE_ROUTES,
  zones: {},
  prodSignals: (a) => {
    const p = choiceProbs(a, "route");
    return Object.fromEntries(MESSAGE_ROUTES.map((o) => [o, p[o] ?? 0]));
  },
  decide: (s, _z, c) => {
    if (isStatusQuestion(messageOf(c))) return "status";
    const ranked = MESSAGE_ROUTES.map((o) => [o, s[o] ?? 0] as const).sort((x, y) => y[1] - x[1]);
    if (ranked[0][1] - ranked[1][1] < THRESHOLDS.messageRouteMargin) return "clarify";
    return ranked[0][0];
  },
  doubtOutcomes: ["clarify"],
  cost: (want, got) => (want === got ? 0 : 1),
};

const REJECTIONS = ["args_invalid", "info_missing"] as const;

/**
 * D3 decide con `review_sensitive`: con el modo automático toda escritura que llega a la revisión es amarilla (las verdes no se revisan, las rojas y, sin modo
 * automático, las amarillas las confirma el usuario), así que `strict` vale siempre y el umbral de `review` no se aplica en ningún caso.
 */
const review: Point = {
  id: "review",
  about: "D3 (umbral estricto, review_sensitive): ¿los argumentos están bien?",
  labels: () => ["approved", ...REJECTIONS],
  signals: () => ["approved", ...REJECTIONS],
  zones: { approved: zoneFromSrc("review_sensitive") },
  prodSignals: (a) => {
    const p = choiceProbs(a, "review");
    return { approved: p.approved ?? Number.NaN, args_invalid: p.args_invalid ?? 0, info_missing: p.info_missing ?? 0 };
  },
  // `reviewOutcome(…, strict = true, reversible)` (engine/call/verify.ts): una escritura que se puede deshacer por completo se aprueba en la zona de duda.
  decide: (s, z, c) => {
    if (verdictOf(s.approved, z.approved) === "accept") return "approved";
    if (c?.flags?.reversible === true && s.approved >= z.approved.reject && s.approved < z.approved.accept) return "approved";
    return argmax(s, REJECTIONS);
  },
  doubtOutcomes: [],
  cost: (want, got) => {
    if (want === got) return 0;
    if (got === "approved") return binaryCost("review", true);
    if (want === "approved") return binaryCost("review", false);
    return 1;
  },
};

const verify: Point = {
  id: "verify",
  about: "D4: ¿el resultado trae datos y cumple el paso?",
  labels: () => ["approved", "no_usable_data", "not_accomplished"],
  signals: () => ["ok", "cumple"],
  zones: { ok: zoneFromSrc("verify_ok"), cumple: zoneFromSrc("verify_cumple") },
  // Sin la pregunta `ok` en la consulta, el código ya la había respondido que sí (`known` de `buildResultVerification`).
  prodSignals: (a, c) => ({ ok: "ok" in c.captured ? noulOf(a, "ok") : 1, cumple: noulOf(a, "cumple") }),
  // `verdictOf` (engine/call/verify.ts): aprueba si pasan las dos; si no, la razón de la primera que falla. Sin el caso `action` (aprobar con aviso en la duda).
  decide: (s, z) =>
    verdictOf(s.ok, z.ok) !== "accept" ? "no_usable_data" : verdictOf(s.cumple, z.cumple) !== "accept" ? "not_accomplished" : "approved",
  doubtOutcomes: [],
  cost: (want, got) => {
    if (want === got) return 0;
    if (got === "approved") return binaryCost("verify_cumple", true);
    if (want === "approved") return binaryCost("verify_cumple", false);
    return 1;
  },
};

export const POINTS: Readonly<Record<PointId, Point>> = {
  first_query: firstQuery,
  continuation: binaryPoint({ id: "continuation", about: "¿el pedido sigue la tarea anterior?", src: "continuation", question: "follow", yes: "follow", no: "new" }),
  route: choicePoint("route", "D1: ¿en qué ruta corre el paso?", "route"),
  tool: choicePoint("tool", "D2: ¿qué herramienta de la ruta?", "selected_tool"),
  review,
  verify,
  completion: binaryPoint({
    id: "completion",
    about: "D5: ¿la solicitud está cumplida?",
    src: "completion",
    question: "request_complete",
    yes: "complete",
    no: "incomplete",
    doubt: "escalate",
  }),
  coverage: binaryPoint({ id: "coverage", about: "¿la primera lista cubre la solicitud?", src: "list_coverage", question: "covers", yes: "covers", no: "missing" }),
  // `classifyItems` (engine/task/itemKind.ts): gather si acepta la probabilidad de `gather`; si no, act. Una pregunta por ítem: cada ítem es un caso.
  item_kind: binaryPoint({
    id: "item_kind",
    about: "¿el ítem del plan obtiene información (gather) o actúa (act)?",
    src: "item_kind",
    question: "kind",
    yes: "gather",
    no: "act",
    read: (a) => choiceProbs(a, "kind").gather ?? Number.NaN,
  }),
  // R2 de `prepareCall` (engine/call/prepare.ts): sin las herramientas que fallaron, si la elegida no alcanza el corte se cambia de ruta. Solo casos con `flags.excluded`.
  tool_switch: binaryPoint({
    id: "tool_switch",
    about: "R2: sin las herramientas que fallaron, ¿la que elige D2 sirve para el paso (keep) o conviene cambiar de ruta (switch)?",
    src: "tool_switch",
    question: "keep",
    yes: "keep",
    no: "switch",
    read: (a, c) => {
      const p = choiceProbs(a, "selected_tool");
      const values = c.options.map((o) => p[o] ?? 0);
      return values.length === 0 ? Number.NaN : Math.max(...values);
    },
  }),
  // `dependentsOf` (engine/task/dependencies.ts): un ítem de atrás cae con el fallido si acepta. Una pregunta por ítem: cada ítem es un caso.
  dependency: binaryPoint({
    id: "dependency",
    about: "¿el ítem B necesita el resultado del ítem A, que falló?",
    src: "dependency",
    question: "needs",
    yes: "dependent",
    no: "independent",
  }),
  // `routeMessage` (session/router.ts): con una pregunta abierta, el mensaje la responde si acepta; en la duda se pregunta al usuario con botones.
  is_answer: binaryPoint({
    id: "is_answer",
    about: "¿el mensaje responde la pregunta abierta de la tarea?",
    src: "is_answer",
    question: "answers",
    yes: "answer",
    no: "other",
    doubt: "clarify",
  }),
  // `selectReads` (engine/call/readSelection.ts): entran las lecturas que acepta `read_relevance`. Una pregunta por lectura: cada lectura es un caso.
  read_relevance: binaryPoint({ id: "read_relevance", about: "¿la lectura sirve para el paso?", src: "read_relevance", question: "relevant", yes: "relevant", no: "irrelevant" }),
  message_route: messageRoute,
};

/** La etapa de la traza (`models[].stage`) de cada punto. */
export const STAGE_OF: Readonly<Record<PointId, string>> = {
  first_query: "first_query",
  continuation: "continuation",
  route: "route",
  tool: "tool",
  review: "review",
  verify: "verify",
  completion: "completion",
  coverage: "coverage",
  item_kind: "item_kind",
  read_relevance: "reads",
  tool_switch: "tool",
  dependency: "dependencies",
  // La sesión no deja traza de tarea: los casos reales salen de `data/real/inputs/` (`synth`).
  is_answer: "session",
  message_route: "session",
};

/**
 * Puntos cuya consulta trae una pregunta por elemento (`k0…`, `r0…`) que ROOT decide por separado: cada pregunta es un caso, con la clave renombrada a la del punto
 * para que las recetas la toquen siempre igual.
 */
export const PER_QUESTION: Partial<Record<PointId, string>> = { item_kind: "kind", read_relevance: "relevant", dependency: "needs" };

/** La pregunta `choice` de D1 y D2 de donde salen las opciones ofrecidas. */
export const CHOICE_KEY: Partial<Record<PointId, string>> = { route: "route", tool: "selected_tool", tool_switch: "selected_tool" };

/** Las zonas efectivas de una receta: las de producción con lo que la receta cambia. */
export function zonesWith(point: Point, override?: Readonly<Record<string, Partial<Zone>>>): Zones {
  const out: Record<string, Zone> = { ...point.zones };
  for (const [k, z] of Object.entries(override ?? {})) {
    const base = out[k] ?? { accept: 0.5, reject: 0.5, inBand: "reject" as const };
    out[k] = { ...base, ...z };
  }
  return out;
}

export function isPointId(s: string): s is PointId {
  return s in POINTS;
}

/** La decisión de producción del caso (con los umbrales de hoy). */
export function prodOutcome(c: Case): string {
  const p = POINTS[c.point];
  return p.decide(p.prodSignals(c.prod.answers, c), p.zones, c);
}
