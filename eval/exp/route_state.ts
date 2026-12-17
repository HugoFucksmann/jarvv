/**
 * eval/exp/route_state.ts
 *
 * Piezas comunes de las variantes de D1 que solo cambian el `state` (`eval/variants/route/route_*.ts`). No es una variante.
 */

import type { RouteDecisionInput } from "../../src/core/contracts.ts";
import { ROUTE_QUESTION, lastFailedBy, type DecisionInput } from "../core/contract.ts";

const NL = "\n";

/** El texto de cada ruta, escrito acá (el eval exige que una variante `prompt` escriba todas las opciones, aunque coincidan con producción). Mismo texto que `DESTINATIONS`. */
const ROUTE_CRITERIA: Record<string, string> = {
  terminal: "Run PowerShell commands for custom queries: virus and malware checks, process start times, filtered or detailed lists, scripts and programs.",
  files_read: "Find and list files and folders, search text inside files, and read file content.",
  files_write: "Create, write, edit, copy, move, rename, delete, compress and convert files and folders.",
  system: "Quick PC reports (hardware, OS, disks, services, network, processes, ports, time) and PC actions: stop a process, settings, power, open an app or URL, clipboard.",
  multimedia: "Play music or video, and control playback and volume.",
  web: "Search for information online, read the content of web pages from URLs, and download files from URLs.",
  agents: "A code project to change or a long investigation with a report, handed to an external agent.",
};

/** Lo hecho en una lista breve: `ruta/herramienta` sin repetir, las últimas 5. */
export function briefDone(done: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const line of done) {
    const m = /([a-z_]+\/[a-z_]+)/.exec(line);
    if (m?.[1] !== undefined) {
      seen.delete(m[1]);
      seen.add(m[1]);
    }
  }
  return [...seen].slice(-5);
}

export function list(title: string, lines: readonly string[]): string | null {
  return lines.length === 0 ? null : `${title}:${NL}${lines.map((l) => `- ${l}`).join(NL)}`;
}

/** Las preguntas y opciones de producción con el `state` que arma `layout`. */
export function withState(
  data: RouteDecisionInput,
  layout: (parts: { req: string | null; step: string; expected: string | null }) => (string | null)[],
  texts: { readonly instructions?: string; readonly criteria?: Readonly<Record<string, string>> } = {},
): DecisionInput {
  const failed = lastFailedBy(data.attempts, (a) => a.route);
  const criteria: Record<string, string> = {};
  for (const route of data.routes) {
    const desc = (texts.criteria ?? ROUTE_CRITERIA)[route];
    if (desc === undefined) throw new Error(`falta el texto de la ruta '${route}'`);
    criteria[route] = failed.get(route) === true ? `${desc} [the last attempt on this route failed]` : desc;
  }
  const parts = { req: data.request ?? null, step: data.step ?? "", expected: null };
  const state = layout(parts)
    .filter((x): x is string => x !== null && x !== "")
    .join(NL);
  return { state, questions: { route: { type: "choice", instructions: texts.instructions ?? ROUTE_QUESTION, criteria } } };
}

/** Las secciones de producción tras el paso: lo hecho completo, intentos, entrada del usuario y entorno. */
export function prodTail(data: RouteDecisionInput): (string | null)[] {
  return [list("Done", data.done.slice()), list("Attempts not approved", data.attempts.map((a) => a.text)), list("User input", data.userInput.slice()), list("Environment", data.env.slice())];
}
