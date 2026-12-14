/**
 * JARVIS Core — Fuentes del pre-chequeo: todo lo que la tarea sabe (pedido, pasos, respuestas, llamadas y el contenido de sus refs), para las comprobaciones
 * «esto no aparece en nada».
 */

import fs from "node:fs";
import type { Call, OutputTaint, TaskContext } from "../../../ctx/index.ts";
import { isPrecheckSource } from "../../../recalledPolicy.ts";
import { reviewViewOptions } from "../../shared/decisionInputs.ts";
import type { PrecheckSources, Segment } from "./types.ts";

/** Etiqueta de lo que devolvió una llamada registrada antes del taint: local y privado (no sube niveles). */
const LEGACY_OUTPUT: OutputTaint = { integrity: "local", confidentiality: "private", from: "legacy" };

const outputOf = (call: Call): OutputTaint => call.taint ?? LEGACY_OUTPUT;

/** Direcciones `http(s)` de un texto, sin repetir y en orden de aparición. */
export function urlsIn(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s"'<>)\]\\]+/gi) ?? [];
  return [...new Set(found.map((u) => u.replace(/[.,;:]+$/, "")))];
}

/** Minúsculas y `/` como separador: la comparación no distingue mayúsculas ni `\` de `/`. */
export function normalizeText(text: string): string {
  return text.split("\\").join("/").toLowerCase();
}

/** Tope de bytes que se leen de cada ref como fuente: las páginas largas superan varios cientos de KB y esto corre en cada llamada. */
export const REF_SOURCE_MAX_BYTES = 400_000;

interface ReadRefResult {
  readonly text: string;
  readonly truncated: boolean;
}

/** Texto de una ref (hasta `REF_SOURCE_MAX_BYTES`) y si se cortó por tamaño, o `null` si el archivo ya no se puede leer. */
function readRefText(where: string): ReadRefResult | null {
  try {
    const fd = fs.openSync(where, "r");
    try {
      const buffer = Buffer.alloc(REF_SOURCE_MAX_BYTES + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const bytesRead = fs.readSync(fd, buffer, offset, buffer.length - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      const truncated = offset > REF_SOURCE_MAX_BYTES;
      return {
        text: buffer.subarray(0, truncated ? REF_SOURCE_MAX_BYTES : offset).toString("utf8"),
        truncated,
      };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

/**
 * Fuentes de la tarea para las comprobaciones "esto no aparece en nada": pedido, pasos, respuestas del usuario y todas las
 * llamadas, incluido el contenido de sus refs (una búsqueda o una página larga queda casi siempre en una ref: sin leerla, las
 * URLs y rutas que aparecen solo ahí se darían por inventadas, o habría que apagar la comprobación en toda la tarea).
 */
export function collectSources(ctx: TaskContext, extra: readonly string[] = []): PrecheckSources {
  const parts: string[] = [ctx.task.request, ...extra];
  const segments: Segment[] = [];
  const user = (text: string, origin: string): void => {
    segments.push({ text: normalizeText(text), integrity: "user", confidentiality: "private", origin });
  };
  user(ctx.task.request, "request");
  for (const r of ctx.find("recalled", {})) {
    if (!isPrecheckSource(r.source)) continue;
    parts.push(r.value);
    // La respuesta anterior la escribió ROOT (pudo traer texto de una página): se marca, pero no cuenta como del usuario.
    if (r.source === "thread" && r.key !== "previous_request") segments.push({ text: normalizeText(r.value), integrity: "local", confidentiality: "private", origin: "thread" });
    // Una entidad de la sesión: lo que vino de la web (`url_*`, `finding_*`) es externo; lo demás (rutas, procesos, la respuesta) lo escribió ROOT en esta PC.
    else if (r.source === "session")
      segments.push({ text: normalizeText(r.value), integrity: /^(?:url|finding)_/.test(r.key) ? "external" : "local", confidentiality: "private", origin: "session" });
    else user(r.value, r.source === "thread" ? "thread" : "memory");
  }
  for (const step of ctx.find("steps", {})) if (step.instruction) parts.push(step.instruction);
  const userInput = JSON.stringify(ctx.view.forReview(reviewViewOptions()).userInput);
  parts.push(userInput);
  user(userInput, "answer");
  let complete = true;
  const calls = ctx.find("calls", {});
  const refs = ctx.find("refs", {});
  // Una ref que ninguna llamada usa (la respuesta larga del usuario que `ask.ts` guarda cuando el hecho `answer_*` queda recortado) también es fuente: lo que el
  // usuario escribió más allá del recorte no puede darse por inventado. Una ref ilegible o mayor al tope deja la comprobación inconclusa, como las de las llamadas.
  const usedByCalls = new Set(calls.map((c) => c.ref).filter((id): id is string => id !== null));
  for (const ref of refs) {
    if (usedByCalls.has(ref.id)) continue;
    const read = readRefText(ref.where);
    if (read === null || read.truncated) complete = false;
    if (read !== null) {
      parts.push(read.text);
      user(read.text, "answer");
    }
  }
  for (const call of calls) {
    // Solo lo que se ejecutó bien da origen: los argumentos de un intento rechazado o con `not_found` eran una suposición.
    if (call.status === "ok" && call.args !== null) parts.push(JSON.stringify(call.args));
    const output = outputOf(call);
    const said = (text: string): void => {
      segments.push({ text: normalizeText(text), integrity: output.integrity, confidentiality: output.confidentiality, origin: call.id });
    };
    if (call.status === "ok" && call.summary !== null) {
      parts.push(call.summary);
      said(call.summary);
    }
    if (call.ref !== null) {
      const ref = refs.find((r) => r.id === call.ref);
      const read = ref === undefined ? null : readRefText(ref.where);
      // Una ref ilegible (archivo borrado) o mayor al tope por ref puede contener lo que se busca fuera de lo leído: la comprobación no es concluyente.
      if (read === null) {
        complete = false;
      } else if (call.status === "ok") {
        parts.push(read.text);
        said(read.text);
        if (read.truncated) complete = false;
      }
    }
  }
  const raw = parts.join("\n");
  return { text: normalizeText(raw), complete, urls: urlsIn(raw), segments };
}
