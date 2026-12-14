/**
 * JARVIS Core — Aprobación por niveles, decidida por código.
 *
 * Siempre activa: clasifica las escrituras por riesgo y `autoMode` (único switch) decide solo quién se encarga del amarillo:
 * - **Verde** — reversible y sin sobrescribir, dentro de las carpetas del usuario (crear una carpeta, un archivo que no existe, mover a un destino que no existe): sin
 *   confirmación y sin revisión de Decisión 3; la poscondición se comprueba en el disco (`engine/call/postcondition.ts`).
 * - **Amarillo** — el resto de las escrituras del catálogo (agregar a un archivo, fuera de las carpetas del usuario, herramientas no clasificadas): sin confirmación con `autoMode`, con
 *   Decisión 3 y su umbral estricto (`THRESHOLDS.reviewSensitive`).
 * - **Rojo** — sobrescribir un archivo que existe, ejecutar comandos que modifican, cortar procesos, herramientas no catalogadas: siempre confirma el usuario.
 *
 * La regla de cada herramienta está en su entrada del catálogo (`tier` en `core/tools/catalog/`); acá solo se la aplica, con el disco real o el que inyecten las pruebas.
 * Lo que Guard ya trata como obligatorio (rutas sensibles, datos sensibles hacia internet) y las coincidencias de la lista negra siguen pidiendo confirmación o rechazando
 * como siempre. Las lecturas no pasan por acá. No hay modelos en esta clasificación.
 */

import fs from "node:fs";

import type { UserEnvironment } from "../environment.ts";
import type { TierDisk } from "../tools/catalog/effects.ts";
import { effectsOf } from "../tools/manifest.ts";
import type { ApprovalTier } from "../types/policy.ts";
import type { UndoPlan } from "../journal/types.ts";
import { underUserFolder } from "../tools/catalog/effects.ts";
import { canonicalPath } from "./allowedDirs.ts";

const REAL: TierDisk = { exists: (p) => fs.existsSync(p), canonical: canonicalPath };

/** El nivel de una escritura del catálogo ya con sus argumentos resueltos. Sin regla o sin información suficiente, amarillo (nunca verde por omisión). */
export function approvalTierOf(tool: string, args: Readonly<Record<string, unknown>>, env: UserEnvironment, disk: TierDisk = REAL): ApprovalTier {
  const rule = effectsOf(tool)?.tier;
  if (rule === undefined) return "yellow";
  try {
    return rule(args, { env, disk, canon: disk.canonical ?? canonicalPath });
  } catch {
    return "yellow";
  }
}

/** Escrituras cuyo rojo es solo por pisar o borrar algo del usuario: el diario las puede devolver tal como estaban (doc de rediseño 07 §6). */
const JOURNALED_RED = new Set(["write_file", "copy_file", "move_file", "delete_file"]);

/** Las rutas que la escritura cambia, según su plan de deshacer. */
function pathsOf(plan: UndoPlan): string[] | null {
  const out: string[] = [];
  for (const t of plan.targets) {
    if (t.kind === "path") out.push(t.path);
    else if (t.kind === "move") out.push(t.from, t.to);
    else return null;
  }
  return out;
}

/**
 * El nivel con el diario de deshacer: una escritura roja de `JOURNALED_RED` con cobertura **completa** baja a amarillo (con modo automático no interrumpe: la revisa D3 con
 * su umbral estricto y queda reversible). Solo si todas sus rutas están dentro de las carpetas del usuario y ninguna es una de esas carpetas (borrar el Escritorio entero
 * sigue preguntando). No cambia nada más: comandos, procesos, apagado, Guard, la lista negra, las rutas sensibles y el taint suben o confirman por su lado.
 */
export function journaledTier(tool: string, tier: ApprovalTier, plan: UndoPlan | null, env: UserEnvironment, canon: (p: string) => string = canonicalPath): ApprovalTier {
  if (tier !== "red" || plan === null || plan.coverage !== "full" || !JOURNALED_RED.has(tool)) return tier;
  const paths = pathsOf(plan);
  if (paths === null || paths.length === 0) return tier;
  const roots = [env.home, env.desktop, env.documents, env.downloads].filter((f): f is string => typeof f === "string" && f !== "").map((f) => canon(f).toLowerCase());
  const safe = paths.every((p) => underUserFolder(p, env, canon) && !roots.includes(canon(p).toLowerCase()));
  return safe ? "yellow" : tier;
}
