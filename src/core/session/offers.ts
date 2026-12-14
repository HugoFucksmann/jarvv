/**
 * JARVIS Core — Lo que la sesión ofrece guardar (doc de rediseño 06 §3–4). Todo por código: el único modelo que interviene es el que propone el par de «acordate que…»,
 * y lo que persiste lo confirma el usuario.
 *
 * - **Hecho explícito:** «acordate que…», «recordá que…», «guardá que…», `/recordar …` (`rememberRequest`).
 * - **Hecho desde una respuesta:** la tarea pidió un dato que faltaba (`info_missing` con el parámetro a la vista) y el usuario respondió con un valor estable
 *   (`answerOffers`). La clave sale del parámetro y del ítem; el valor, de la respuesta tal cual.
 * - **Hecho desde una corrección:** una nota del tipo «mi carpeta de proyectos es D:\Proy» (`correctionOffer`).
 * - **Rutina:** una tarea de varios ítems que terminó `completed` (`routineOffer`).
 */

import { answersOf, isExecuted } from "../ctx/index.ts";
import type { ContextData } from "../ctx/index.ts";
import { missingArgOf } from "../tools/missingArg.ts";

/** Una oferta de guardar algo, pendiente de la elección del usuario. */
export type PendingOffer =
  | {
      readonly kind: "memory";
      readonly id: string;
      readonly key: string;
      readonly value: string;
      readonly origin: "explicit" | "answer" | "correction";
      readonly taskId: string | null;
    }
  | { readonly kind: "routine"; readonly id: string; readonly taskId: string; readonly request: string; readonly items: readonly string[] };

/**
 * «acordate que…», «recordá que…», «no te olvides (de) que…», «anotá que…» o `/recordar …`. Las formas habladas piden «que»: «acordate de comprar pan» o «recordame
 * mañana…» son recordatorios, y «guardá el archivo…» es una acción; siguen como pedidos.
 */
const REMEMBER = /^\s*(?:\/recordar\b|(?:acordate|acuerdate|acuérdate|recorda|recordá|recuerda|guarda|guardá|anota|anotá|no\s+te\s+olvides(?:\s+de)?)\s+que\s+)/i;

/** El texto a recordar si el mensaje pide guardar un hecho («acordate que mi auto es azul» → «mi auto es azul»); si no, `null`. */
export function rememberRequest(message: string): string | null {
  if (!REMEMBER.test(message)) return null;
  const rest = message.replace(REMEMBER, "").trim();
  return rest === "" ? null : rest;
}

/** «mi X es Y», «X es Y», «X = Y», «X: Y» → par; si no, `null`. Respaldo cuando no hay generativo, y la detección de correcciones. */
export function factFromSentence(text: string): { key: string; value: string } | null {
  const t = text.trim().replace(/[.!]+$/, "");
  // Una pregunta no es un dato («qué hora es en Tokio»).
  if (/[?¿]/.test(t) || /^(?:qu[eé]|c[oó]mo|cu[aá]ndo|d[oó]nde|cu[aá]l|cu[aá]nto|qui[eé]n)(?=\s|$)/i.test(t)) return null;
  // Los dos puntos de una unidad («E:\…») no separan clave y valor.
  const m =
    /^(?:(?:mi|mis|el|la|los|las)\s+)?(.{2,60}?)\s+(?:es|son|está en|esta en|queda en|van en|va en|están en|estan en)\s+(.{1,300})$/i.exec(t) ??
    /^(.{2,60}?)\s*(?:=|:(?![\\/]))\s*(.{1,300})$/.exec(t);
  if (m === null) return null;
  const key = m[1].trim();
  const value = m[2].trim();
  return key === "" || value === "" ? null : { key, value };
}

/** Una corrección que afirma un dato estable del usuario («no, mi carpeta de proyectos es D:\Proy»). */
export function correctionOffer(note: string): { key: string; value: string } | null {
  const m = /\bmis?\s+(.{2,60}?)\s+(?:es|son|está en|esta en|queda en)\s+(.{1,300})$/i.exec(note.trim().replace(/[.!]+$/, ""));
  if (m === null) return null;
  return { key: m[1].trim(), value: m[2].trim() };
}

const PARAM_LABELS: Readonly<Record<string, string>> = {
  path: "ruta",
  folder: "carpeta",
  directory: "carpeta",
  dir: "carpeta",
  destination: "carpeta destino",
  file: "archivo",
  url: "url",
  to: "destinatario",
  email: "email",
  name: "nombre",
  query: "búsqueda",
};
const STOP = new Set(["para", "como", "este", "esta", "esto", "desde", "hasta", "sobre", "todos", "todas", "luego", "después", "despues"]);

/** Un valor que vale la pena recordar: corto, de una línea, que no sea una pregunta ni un «sí/no». */
const stableValue = (value: string): boolean =>
  value.length >= 2 && value.length <= 160 && !value.includes("\n") && !value.trim().endsWith("?") && !/^(?:s[ií]|no|ok|dale|listo|bueno)\.?$/i.test(value.trim());

/** Clave de un dato respondido: el parámetro en palabras y las dos palabras más largas del ítem («carpeta facturas mensuales»). El usuario la edita al confirmar. */
function keyOf(param: string, goal: string): string {
  const label = PARAM_LABELS[param.toLowerCase()] ?? param;
  const words = goal
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4 && !STOP.has(w) && !label.includes(w));
  const picked = [...new Set(words)].sort((a, b) => b.length - a.length).slice(0, 2);
  return [label, ...picked].join(" ").slice(0, 80);
}

/** Los datos que la tarea tuvo que preguntar y el usuario respondió con un valor estable (doc 06 §3.2). Solo tareas que salieron bien. */
export function answerOffers(data: Pick<ContextData, "task" | "calls" | "facts" | "steps" | "plan">): { key: string; value: string }[] {
  if (data.task.state !== "completed" && data.task.state !== "partial") return [];
  const out: { key: string; value: string }[] = [];
  for (const call of data.calls) {
    if (call.status !== "info_missing") continue;
    const param = missingArgOf(call.summary);
    if (param === null) continue;
    const answer = answersOf(data.facts, call.stepId).find((a) => a.at >= call.at && !a.key.includes("_p"));
    const value = answer?.value?.split(" -> ").slice(1).join(" -> ").trim() ?? "";
    if (!stableValue(value)) continue;
    // El dato tuvo que servir: alguna llamada ejecutada del mismo paso lo usó.
    if (!data.calls.some((c) => c.stepId === call.stepId && isExecuted(c) && c.status !== "denied" && JSON.stringify(c.args ?? {}).includes(JSON.stringify(value).slice(1, -1)))) continue;
    const step = data.steps.find((s) => s.id === call.stepId);
    const goal = data.plan.find((i) => i.id === step?.itemId)?.goal ?? step?.instruction ?? "";
    const key = keyOf(param, goal);
    if (!out.some((o) => o.key === key)) out.push({ key, value });
  }
  return out.slice(0, 2);
}

/** Una tarea de varios ítems que terminó bien: se ofrece guardarla como rutina (doc 06 §4). */
export function routineOffer(data: Pick<ContextData, "task" | "plan">): readonly string[] | null {
  if (data.task.state !== "completed") return null;
  const done = [...data.plan].filter((i) => i.state === "done").sort((a, b) => a.order - b.order);
  return done.length >= 2 ? done.map((i) => i.goal) : null;
}
