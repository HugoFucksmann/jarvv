/** Plazos, cancelación y sondeo de archivos binarios que comparten las herramientas de archivos. */

import { randomUUID } from "node:crypto";
import fs from "node:fs";

/** Calcula el presupuesto efectivo de tiempo reservando un margen para el cierre limpio del host. */
export function effectiveTimeoutMs(defaultMs: number, optionTimeoutMs?: number, marginMs = 1_500): number {
  if (optionTimeoutMs === undefined) return defaultMs;
  if (optionTimeoutMs <= marginMs + 500) {
    return Math.min(defaultMs, Math.max(optionTimeoutMs, 1));
  }
  return Math.min(defaultMs, optionTimeoutMs - marginMs);
}

/** Sufijo de un archivo temporal o de respaldo junto al destino: dos operaciones simultáneas (aun en el mismo milisegundo) no comparten nombre. */
export const tempSuffix = (): string => `${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;

/** Cuántos bytes del comienzo de un archivo se miran para decidir si es binario. */
const BINARY_PROBE_BYTES = 8_192;

/** ¿Estos bytes parecen de un archivo binario? Un byte NUL en el primer bloque (`BINARY_PROBE_BYTES`) lo delata. */
export const looksBinary = (bytes: Uint8Array): boolean => bytes.subarray(0, BINARY_PROBE_BYTES).includes(0);

/** Lo mismo, leyendo solo el primer bloque del archivo (sin cargarlo entero). */
export async function isBinaryFile(filePath: string): Promise<boolean> {
  const handle = await fs.promises.open(filePath, "r");
  try {
    const block = Buffer.allocUnsafe(BINARY_PROBE_BYTES);
    const { bytesRead } = await handle.read(block, 0, BINARY_PROBE_BYTES, 0);
    return looksBinary(block.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

/** Cede el turno al bucle de eventos para no bloquearlo en recorridos largos. */
export const yieldEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Compite una promesa contra `AbortSignal` limpiando siempre el listener para evitar fugas de memoria. */
export async function raceAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<{ readonly aborted: true } | { readonly aborted: false; readonly value: T }> {
  if (signal?.aborted) return { aborted: true };
  if (signal === undefined) return { aborted: false, value: await promise };

  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<{ readonly aborted: true }>((resolve) => {
    onAbort = () => resolve({ aborted: true });
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([
      promise.then((value) => ({ aborted: false as const, value })),
      abortPromise,
    ]);
  } finally {
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
  }
}
