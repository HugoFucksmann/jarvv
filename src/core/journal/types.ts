/**
 * JARVIS Core — Tipos del diario de deshacer (doc de rediseño 07 §3).
 *
 * El diario es un almacén aparte del `TaskContext`: dura más que la tarea y se consulta entre tareas. Cada entrada dice cómo deshacer una llamada (`inverse`, en orden),
 * cómo quedó todo justo después de ejecutarla (`post`, para detectar conflictos) y hasta dónde llega lo que promete (`coverage`): solo una cobertura completa podrá
 * cambiar un nivel o una decisión (F3c); parcial y manual se registran para poder ofrecer el deshacer.
 */

/** `full`: se puede volver exactamente a lo de antes. `partial`: se restaura lo que se pudo ver (un comando). `manual`: no hay copia (supera el tope). */
export type Coverage = "full" | "partial" | "manual";

export type EntryState = "active" | "undone" | "conflict" | "expired";

/** Qué hacer para deshacer, paso a paso. */
export type InverseOp =
  /** Borrar lo que creó la llamada. `ifEmpty`: una carpeta, solo si sigue vacía. */
  | { readonly op: "delete"; readonly path: string; readonly ifEmpty?: true }
  /** Volver un archivo a esta copia. */
  | { readonly op: "restore"; readonly path: string; readonly blob: string }
  /** Volver una carpeta a esta copia (`trees/<tree>`). */
  | { readonly op: "restore_tree"; readonly path: string; readonly tree: string }
  /** Mover de vuelta. */
  | { readonly op: "move"; readonly from: string; readonly to: string }
  /** Volver un ajuste de la PC a su valor anterior (lo aplica la herramienta `pc_settings`). */
  | { readonly op: "setting"; readonly name: string; readonly value: string | number }
  /** Volver el portapapeles al texto anterior (lo aplica la herramienta `clipboard`). */
  | { readonly op: "clipboard"; readonly blob: string };

/** Cómo quedó una ruta justo después de ejecutar. */
export interface PathProbe {
  readonly path: string;
  readonly exists: boolean;
  readonly size?: number;
  /** sha256 del contenido (archivos dentro del tope); una carpeta no lleva hash. */
  readonly hash?: string;
}

export interface JournalEntry {
  readonly id: string;
  readonly at: number;
  readonly taskId: string;
  readonly callId: string;
  readonly tool: string;
  readonly coverage: Coverage;
  readonly inverse: readonly InverseOp[];
  readonly post: readonly PathProbe[];
  /** Qué se va a revertir, en una línea para el usuario («restaurar C:\…\notas.txt»). */
  readonly summary: string;
  readonly state: EntryState;
}

/**
 * Lo que una llamada puede cambiar y cómo hay que cuidarlo, según su entrada del catálogo (`effects.undo`).
 * - `replace`: la ruta se crea, se pisa o se borra entera (escribir, editar, copiar, convertir, comprimir, borrar).
 * - `into`: se escribe adentro de una carpeta (extraer un zip): si la carpeta no existía se puede borrar entera; si existía, la cobertura es parcial.
 * - `folder`: se crea una carpeta (si ya existía, no hay nada que deshacer).
 */
export type UndoTarget =
  | { readonly kind: "path"; readonly path: string; readonly role: "replace" | "into" | "folder" }
  | { readonly kind: "move"; readonly from: string; readonly to: string }
  | { readonly kind: "setting"; readonly name: string }
  | { readonly kind: "clipboard" }
  | { readonly kind: "command"; readonly command: string };

/** La inversa planeada antes de confirmar (sin copiar nada todavía: el usuario puede rechazar). */
export interface UndoPlan {
  readonly coverage: Coverage;
  readonly targets: readonly UndoTarget[];
  /** Por qué la cobertura no es completa, si no lo es. */
  readonly note?: string;
}

/** La inversa ya capturada (copias hechas, valores leídos) justo antes del despacho. */
export interface CapturedUndo {
  readonly id: string;
  readonly coverage: Coverage;
  readonly inverse: readonly InverseOp[];
  /** Las rutas que se sondean después de ejecutar. */
  readonly watch: readonly string[];
  /** Cómo estaban esas rutas justo antes del despacho: una llamada que falló deja entrada solo si algo cambió igual (escritura a medias). */
  readonly pre: readonly PathProbe[];
  readonly summary: string;
}
