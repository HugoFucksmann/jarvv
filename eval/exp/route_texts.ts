/**
 * eval/exp/route_texts.ts
 *
 * Textos que comparten las variantes de D1 `route_*` (encabezado, pregunta y criterios). Sin ejemplos: descripciones objetivas y preguntas generales.
 * No es una variante.
 */

/** El encabezado de `route_header` (la ganadora de la ronda 1). */
export const HEADER_V1 = "You route ONE step of a larger task. The full request is only background. The already done list is finished work. Choose the route for the current step only.";

/** Cada clave dice qué es y que nunca es lo que se enruta. */
export const HEADER_V2 = "You route one step of a larger task. FULL REQUEST is background: it is never what you route. ALREADY DONE is finished work: it is never what you route. CURRENT STEP is the only text you route.";

/** La pregunta general: todo paso actúa sobre algo, y las opciones son esos objetos. */
export const OBJECT_QUESTION = "What does the current step act on?";

/** La regla léxica de la pregunta de producción, reducida a lo que se puede comprobar en el texto del paso. */
export const TERMINAL_RULE = "If the step names the terminal, PowerShell or a command, answer terminal.";

/** Las seis rutas descritas por el objeto sobre el que actúa el paso. */
export const OBJECT_CRITERIA: Readonly<Record<string, string>> = {
  terminal: "A command, script or program to run, or data to compute or transform by running one (count, group, compare, parse).",
  files_read: "Files or folders on disk, only to find, list, search inside or read them.",
  files_write: "Files or folders on disk, to create, edit, copy, move, rename, delete, compress or convert them.",
  system: "The PC and its state: hardware, OS, disks, services, processes, ports, network, time, settings, power, clipboard; or opening an app, URL or path on screen.",
  multimedia: "Audio and video playback: play, pause, skip, seek, volume, and what is playing now.",
  web: "Information that lives online: search the web, read web pages, or download from a URL.",
  agents: "A code project to change or a long investigation with a report, handed to an external agent.",
};
