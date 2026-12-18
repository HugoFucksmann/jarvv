/**
 * JARVIS Core — El mensaje de «falta un argumento» del pre-chequeo, y cómo se lee de vuelta.
 *
 * Una llamada rechazada con `info_missing` por el pre-chequeo dice QUÉ parámetro quedó vacío. Ese dato es lo único que permite hacerle al usuario una pregunta concreta (y no
 * una que repita el tema del paso): el motor lo lee del resumen de la llamada y la vista de la pregunta lo muestra. Es una hoja sin dependencias: la importan el pre-chequeo
 * (`engine/call/precheck/`), el motor (`engine/call/infoMissing.ts`) y el renderizador (`render/ask.ts`), y el formato vive en un solo lugar.
 */

/** El resumen de una llamada rechazada porque `key` quedó vacío (`why` = «empty» o «'N/A'»). */
export const missingArgSummary = (key: string, why: "empty" | "N/A"): string =>
  `The argument '${key}' is ${why === "empty" ? "empty" : "'N/A'"}: the value it needs is missing from the task.`;

const MISSING_ARG = /^The argument '([^']+)' is (?:empty|'N\/A'): the value it needs is missing from the task\.$/;

/** El resumen de una escritura cuyo destino no nombró nadie (`engine/call/authorize.ts`): también es un dato concreto que pedirle al usuario, dónde. */
export const unnamedTargetSummary = (guessed: string): string =>
  `The request does not say where to save this; the location "${guessed}" was guessed. Ask the user where to write it (folder or file name).`;

const UNNAMED_TARGET = /^The request does not say where to save this; the location ".*" was guessed\. Ask the user where to write it \(folder or file name\)\.$/s;

/** ¿El resumen es el de un destino sin nombrar? */
export const isUnnamedTarget = (summary: string | null): boolean => summary !== null && UNNAMED_TARGET.test(summary.trim());

/** El parámetro que quedó vacío según el resumen de una llamada `info_missing` del pre-chequeo; `null` si el resumen es de otra cosa (la revisión de argumentos no dice qué falta). */
export function missingArgOf(summary: string | null): string | null {
  return summary === null ? null : (MISSING_ARG.exec(summary.trim())?.[1] ?? null);
}
