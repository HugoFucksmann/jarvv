/**
 * JARVIS Core — Poscondiciones de las escrituras del catálogo, comprobadas en el disco.
 *
 * Una escritura exitosa deja algo que el código puede mirar: `create_folder` → la carpeta existe; `move_file` → el origen ya no está y el destino sí;
 * `write_file` → el archivo existe (y no está vacío si se le pidió escribir texto). Decisión 4 fallaba justo en esos hechos: rechazó un `Move-Item` correcto
 * (`ok` 0,51) y aprobó una copia donde se pidió mover (`docs/evaluacion/limitaciones/d3-2b.md`). Cumplida la poscondición el código aprueba sin consultar al modelo; no
 * cumplida, rechaza. Si no se puede comprobar (ruta relativa, referencia sin resolver, otra herramienta, error al leer el disco) devuelve `null` y decide el modelo.
 *
 * Qué comprueba cada herramienta (`disk`) y qué respuestas de la verificación da por sabidas (`verify`) está en su entrada del catálogo (`core/tools/catalog/`); acá solo se
 * aplica, con el disco real o el que inyecten las pruebas.
 */

import fs from "node:fs";

import type { VerifyCheckKey } from "../../contracts.ts";
import type { Postcondition } from "../../tools/catalog/effects.ts";
import { effectsOf } from "../../tools/manifest.ts";
import type { DiskView } from "../../types/disk.ts";

/** Cómo mira el disco: inyectable para las pruebas (definido en `types/disk.ts`). */
export type { DiskView };

export const REAL_DISK: DiskView = {
  exists: (p) => fs.existsSync(p),
  isDirectory: (p) => fs.statSync(p).isDirectory(),
  size: (p) => fs.statSync(p).size,
  readText: (p, maxBytes) => {
    try {
      const fd = fs.openSync(p, "r");
      try {
        const buffer = Buffer.alloc(maxBytes);
        const read = fs.readSync(fd, buffer, 0, maxBytes, 0);
        const chunk = buffer.subarray(0, read);
        return chunk.includes(0) ? null : chunk.toString("utf8");
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return null;
    }
  },
  list: (p, max) => {
    try {
      return fs.readdirSync(p).slice(0, max);
    } catch {
      return null;
    }
  },
};

/** Lo que la herramienta dejó en el disco según su poscondición; `null` si no declara una, no hay argumentos, no se puede comprobar o el disco falla. */
export function postconditionOf(tool: string, args: Readonly<Record<string, unknown>> | null, disk: DiskView = REAL_DISK): Postcondition {
  if (args === null) return null;
  const check = effectsOf(tool)?.disk;
  if (check === undefined || check === "none") return null;
  try {
    return check(args, disk);
  } catch {
    return null;
  }
}

/** Resumen que dice que no hay nada: no es un dato aunque el estado sea `ok` (p. ej. «Directorio vacío.» para `depth: 0`). */
const EMPTY_RESULT = /^\s*(?:directorio vac[ií]o|empty directory|\(?empty\)?|no hay (?:archivos|elementos)|no files)\W*$/i;

/** ¿El código puede responder la pregunta `ok` de la verificación? Estado `ok` de una herramienta cuyo resultado es el dato mismo (`verify.okIsData`), con contenido. */
export function codeAnswersOk(tool: string, status: string, summary: string | null): boolean {
  if (effectsOf(tool)?.verify?.okIsData !== true || status !== "ok") return false;
  if (summary === null || summary.trim() === "") return false;
  return !EMPTY_RESULT.test(summary);
}

/** ¿El código puede responder la pregunta `cumple` de la verificación? Estado `ok` y un resumen que la propia herramienta ya cerró como cumplido (`verify.cumpleWhen`). */
export function codeAnswersCumple(tool: string, status: string, summary: string | null): boolean {
  const when = effectsOf(tool)?.verify?.cumpleWhen;
  return when !== undefined && status === "ok" && summary !== null && when.test(summary);
}

/**
 * Las preguntas de `VERIFY_CHECKS` que el código ya responde para esta llamada, con su valor: no se le preguntan al modelo y entran tal cual al veredicto (`verdictOf`). Una sola definición para producción
 * (`verifyCall`) y para el laboratorio de eval, que arma la misma consulta. Una búsqueda `found` trae datos, así que resuelve también `ok`.
 */
export function knownVerifyAnswers(tool: string, status: string, summary: string | null): Partial<Record<VerifyCheckKey, number>> {
  const cumple = codeAnswersCumple(tool, status, summary);
  return { ...(cumple || codeAnswersOk(tool, status, summary) ? { ok: 1 } : {}), ...(cumple ? { cumple: 1 } : {}) };
}
