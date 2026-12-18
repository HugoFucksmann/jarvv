/**
 * JARVIS Core — Puntos de decisión: dónde el código decide con una probabilidad del modelo de decisión, y cómo (doc de rediseño 04 §3–4).
 *
 * Cada fila declara, además del corte que hoy aprueba (`thresholds.ts`, que sigue siendo la fuente de los valores medidos), lo que antes quedaba implícito en cada `>=`:
 * - `zones`: con `accept` o más se acepta; por debajo de `reject` se rechaza; en el medio está la **zona de duda**, donde el modelo acierta poco (medido en los docs de jarvv).
 * - `inBand`: qué rige en la zona de duda. Hoy todas las filas eligen el lado que ya regía con el `>=` único, así que esta tabla no cambia ninguna decisión.
 * - `safeSide`: qué rige si el modelo no responde (lo aplican `queryModel` y `closeOnFailure` en el motor; acá queda escrito).
 * - `cost`: cuánto cuesta un falso «sí» y un falso «no» (GUIA_DECISION §2.6, escrito como dato).
 *
 * `judge` es la única comparación: el motor no compara probabilidades por su cuenta. Sin lógica fuera de `judge` y sin importaciones salvo los umbrales, para que cualquier
 * capa (motor, tipos) la lea. Una probabilidad que no es un número finito cae en `reject`, igual que con el `>=` de antes.
 */

import { THRESHOLDS } from "./thresholds.ts";

/** Qué hacer en la zona de duda. `side`: un lado fijo; `escalate`: el llamador consulta al siguiente juez; `report`: aceptar y avisar en la respuesta final; `ask_user`: preguntar. */
export type BandAction =
  | { readonly kind: "side"; readonly value: "accept" | "reject" }
  | { readonly kind: "escalate" }
  | { readonly kind: "report" }
  | { readonly kind: "ask_user" };

export type Cost = "low" | "high";

export interface DecisionPoint {
  /** Qué pregunta el punto, en una línea; el texto del prompt vive en `models/prompts/decision.ts`. */
  readonly about: string;
  readonly zones: { readonly accept: number; readonly reject: number };
  readonly inBand: BandAction;
  /** Lo que rige sin respuesta del modelo. */
  readonly safeSide: "accept" | "reject" | "pause";
  readonly cost: { readonly falseAccept: Cost; readonly falseReject: Cost };
}

const T = THRESHOLDS;
const REJECT_IN_BAND: BandAction = { kind: "side", value: "reject" };
const ACCEPT_IN_BAND: BandAction = { kind: "side", value: "accept" };

/** Un corte sin zona de duda: el punto separa bien y `accept` = `reject`. */
const sharp = (cut: number) => ({ accept: cut, reject: cut });

export const DECISION_POINTS = {
  /** D0: ¿es charla? En la zona (0,5 a 0,7 rondaban las preguntas de hechos) sigue como tarea: tratar una charla como tarea solo cuesta una consulta de más. */
  first_query_chat: {
    about: "D0: la solicitud es charla",
    zones: { accept: T.firstQuery.chat, reject: 0.5 },
    inBand: REJECT_IN_BAND,
    safeSide: "reject",
    cost: { falseAccept: "high", falseReject: "low" },
  },
  /** D0: ¿pide varias acciones? */
  first_query_multi: {
    about: "D0: la solicitud pide varias acciones",
    zones: sharp(T.firstQuery.multi),
    inBand: REJECT_IN_BAND,
    safeSide: "reject",
    cost: { falseAccept: "low", falseReject: "low" },
  },
  /** El pedido continúa la tarea anterior. Separa del todo (28/28 a 0,3); no detectar equivale a no tener hilo. */
  continuation: {
    about: "el pedido continúa la tarea anterior",
    zones: sharp(T.continuation),
    inBand: REJECT_IN_BAND,
    safeSide: "reject",
    cost: { falseAccept: "low", falseReject: "low" },
  },
  /** D3: los argumentos de una escritura están bien. Zona 0,4 a 0,6: hoy rechaza (R1). Con el diario de deshacer (F3c) acepta si la escritura es reversible por completo. */
  review: {
    about: "D3: los argumentos de la escritura son correctos",
    zones: { accept: T.review, reject: 0.4 },
    inBand: REJECT_IN_BAND,
    safeSide: "pause",
    cost: { falseAccept: "high", falseReject: "low" },
  },
  /** Sesión: el mensaje responde la pregunta abierta de la tarea. En la zona se pregunta con botones: un pedido nuevo tomado por respuesta arruina la pregunta. */
  is_answer: {
    about: "sesión: el mensaje responde la pregunta abierta",
    zones: { accept: T.isAnswer.accept, reject: T.isAnswer.reject },
    inBand: { kind: "ask_user" },
    safeSide: "pause",
    cost: { falseAccept: "high", falseReject: "low" },
  },
  /** R2: la herramienta que D2 elige sin las que fallaron sirve para el paso. Debajo, se cambia de ruta (R3) en lugar de probar una herramienta cualquiera. */
  tool_switch: {
    about: "R2: la herramienta que queda sirve para el paso",
    zones: sharp(T.toolSwitch),
    inBand: REJECT_IN_BAND,
    safeSide: "reject",
    cost: { falseAccept: "high", falseReject: "low" },
  },
  /** D3 con umbral estricto: nivel 2 de la lista negra o escritura amarilla con `autoMode`. */
  review_sensitive: {
    about: "D3 estricta: comando sensible o escritura amarilla en automático",
    zones: { accept: T.reviewSensitive, reject: 0.4 },
    inBand: REJECT_IN_BAND,
    safeSide: "pause",
    cost: { falseAccept: "high", falseReject: "low" },
  },
  /** D4 `ok`: el resultado trae datos o confirma el éxito. Bajo 0,1 no hay ningún «sí»; sobre 0,1 los «sí» son el 99 %: desde F3c la zona acepta. */
  verify_ok: {
    about: "D4: el resultado trae datos o confirma el éxito",
    zones: { accept: T.verify.ok, reject: 0.1 },
    inBand: ACCEPT_IN_BAND,
    safeSide: "pause",
    cost: { falseAccept: "low", falseReject: "high" },
  },
  /**
   * D4 `cumple`: entre 0,2 y 0,9 acierta como una moneda. En la zona rechaza; en una acción sin poscondición comprobable, `verdictOf` la acepta con aviso (`report`, F3c):
   * rechazar una acción ya hecha lleva a repetirla.
   */
  verify_cumple: {
    about: "D4: el resultado cumple el paso",
    zones: { accept: T.verify.cumple, reject: 0.2 },
    inBand: REJECT_IN_BAND,
    safeSide: "pause",
    cost: { falseAccept: "low", falseReject: "high" },
  },
  /** D5 con la lista vacía: la solicitud está cumplida. En la zona se escala a la consulta de pendientes, que confirma qué falta. `reject` es `incompleteBelow`. */
  completion: {
    about: "D5: la solicitud completa ya está cumplida",
    zones: { accept: T.completion.approve, reject: T.completion.incompleteBelow },
    inBand: { kind: "escalate" },
    safeSide: "pause",
    cost: { falseAccept: "high", falseReject: "low" },
  },
  /** La primera lista cubre la solicitud. Desde 0,99 cierra sin D5; en la zona decide D5; bajo `coverageLow` además se avisa en el log. */
  list_coverage: {
    about: "la primera lista de pendientes cubre la solicitud",
    zones: { accept: T.completion.listCoverageClose, reject: T.completion.coverageLow },
    inBand: REJECT_IN_BAND,
    safeSide: "reject",
    cost: { falseAccept: "high", falseReject: "low" },
  },
  /** Un ítem depende del fallido. Separa del todo (0,00–0,06 contra 0,98–1,00). */
  dependency: {
    about: "el ítem depende del ítem fallido",
    zones: sharp(T.dependency),
    inBand: ACCEPT_IN_BAND,
    safeSide: "accept",
    cost: { falseAccept: "low", falseReject: "high" },
  },
  /** Una lectura es relevante para el paso (la propia da 0,98–1,00; las demás 0,01–0,55). */
  read_relevance: {
    about: "la lectura es relevante para el paso",
    zones: sharp(T.readRelevance),
    inBand: REJECT_IN_BAND,
    safeSide: "accept",
    cost: { falseAccept: "low", falseReject: "high" },
  },
  /** Tipo de un ítem del plan: obtiene información (`gather`) o actúa (`act`). Misma pregunta y corte que tenía el libro de requisitos (borrado en F3b); sin respuesta, el ítem queda sin tipo. */
  item_kind: {
    about: "el ítem del plan obtiene información (no actúa sobre la PC)",
    zones: sharp(T.itemKind),
    inBand: REJECT_IN_BAND,
    safeSide: "reject",
    cost: { falseAccept: "low", falseReject: "low" },
  },
  /**
   * El entregable contiene lo averiguado o un resultado hecho con eso. Solo se pregunta por las sospechas de la comprobación de texto. Aceptar de más deja un archivo sin un dato
   * (Decisión 5 y la respuesta final siguen); rechazar de más abre un ítem que agrega al archivo lo que ya tenía con otra forma (la corrida real del 2026-12-17 escribió
   * «1200, 800» debajo del total y corrompió `total.txt`).
   */
  /** El pedido nombra el destino de una escritura que la procedencia no encontró. Rechazar es preguntarle al usuario dónde (barato); aceptar de más escribe donde nadie dijo. */
  place_named: {
    about: "el pedido nombra el lugar donde se va a escribir",
    zones: sharp(T.placeNamed),
    inBand: REJECT_IN_BAND,
    safeSide: "reject",
    cost: { falseAccept: "high", falseReject: "low" },
  },
  deliverable_use: {
    about: "el entregable contiene lo averiguado o un resultado hecho con eso",
    zones: sharp(T.deliverableUse),
    inBand: REJECT_IN_BAND,
    safeSide: "reject",
    cost: { falseAccept: "low", falseReject: "high" },
  },
} as const satisfies Record<string, DecisionPoint>;

export type DecisionPointId = keyof typeof DECISION_POINTS;

export type Zone = "accept" | "reject" | "band";

export interface Verdict {
  readonly point: DecisionPointId;
  readonly p: number;
  readonly zone: Zone;
  /** Lo que el código toma como respuesta. En la zona de duda, lo que dice `inBand`: `side` según su lado, `report` acepta, `escalate` y `ask_user` no aceptan (el llamador sigue). */
  readonly accepted: boolean;
  /** La acción de la zona de duda, solo si `zone` es `band`. */
  readonly band: BandAction | null;
}

/** Zona de `p` en el punto: `accept` desde `zones.accept`, `reject` por debajo de `zones.reject`, `band` en el medio. Un `p` no finito es `reject`. */
export function zoneOf(point: DecisionPointId, p: number): Zone {
  const { accept, reject } = DECISION_POINTS[point].zones;
  if (!Number.isFinite(p)) return "reject";
  if (p >= accept) return "accept";
  if (p < reject) return "reject";
  return "band";
}

/** El veredicto del punto para la probabilidad `p`. */
export function judge(point: DecisionPointId, p: number): Verdict {
  const zone = zoneOf(point, p);
  if (zone !== "band") return { point, p, zone, accepted: zone === "accept", band: null };
  const band: BandAction = DECISION_POINTS[point].inBand;
  return { point, p, zone, accepted: bandAccepts(band), band };
}

/** Si la acción de la zona de duda da la respuesta por aceptada. */
function bandAccepts(band: BandAction): boolean {
  return band.kind === "report" || (band.kind === "side" && band.value === "accept");
}

/** Atajo: ¿el punto acepta `p`? */
export const accepts = (point: DecisionPointId, p: number): boolean => judge(point, p).accepted;
