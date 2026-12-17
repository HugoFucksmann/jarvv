/**
 * eval-decision/types.ts — Tipos del eval de Decisión con casos reales (diseño: doc 10 de `diseno/`).
 *
 * Tres piezas: el **caso** (una consulta real a Decisión, congelada), la **etiqueta** (la opción correcta) y la **receta** (cómo se pregunta y cómo se decide). El
 * **punto** es el contrato de ROOT: qué opciones existen, qué señales necesita y cómo las convierte en su decisión final.
 */

import type { ChoiceQ, NoulQ, ScoreQ } from "../eval/core/types.ts";

export type Question = ChoiceQ | NoulQ | ScoreQ;
export type Questions = Record<string, Question>;

/** Respuesta del servidor de decisión por pregunta (`/v1/systemone`). */
export type Answer =
  | { readonly type: "choice"; readonly choice: string; readonly probabilities: Readonly<Record<string, number>> }
  | { readonly type: "noul"; readonly noul: number }
  | { readonly type: "score"; readonly probabilities: Readonly<Record<string, number>> };
export type Answers = Readonly<Record<string, Answer>>;

/** Las probabilidades que el punto convierte en decisión (p. ej. `chat` y `multi` en D0, una por ruta en D1). Cada una entre 0 y 1. */
export type Signals = Record<string, number>;

/** Qué hacer en la zona de duda de una señal, como en `src/core/decisionPoints.ts`. `doubt`: no acepta ni rechaza (escala o pregunta). */
export type InBand = "accept" | "reject" | "doubt";

/** Zona de una señal: acepta desde `accept`, rechaza por debajo de `reject`; en el medio rige `inBand`. */
export interface Zone {
  readonly accept: number;
  readonly reject: number;
  readonly inBand: InBand;
}
export type Zones = Readonly<Record<string, Zone>>;

export type PointId =
  | "first_query"
  | "continuation"
  | "route"
  | "tool"
  | "tool_switch"
  | "review"
  | "verify"
  | "completion"
  | "coverage"
  | "item_kind"
  | "read_relevance"
  | "dependency"
  | "is_answer"
  | "message_route";

/** De dónde sale un caso: una consulta de ROOT (`real`) o una entrada inventada pasada por el constructor de ROOT (`synthetic`). */
export type Source = "real" | "synthetic";
/** `dev` para ajustar; `holdout` para confirmar sin haberlo mirado. */
export type Split = "dev" | "holdout";

/** Una consulta a Decisión, tal como la vio el modelo. Un caso real se escribe una vez al extraerlo y no se reescribe; uno sintético se regenera con `synth`. */
export interface Case {
  /** `<point>-<hash>`: el hash es del estado y las opciones; dos consultas iguales son un caso. */
  readonly id: string;
  readonly point: PointId;
  readonly state: string;
  /** Las opciones que ROOT ofreció (rutas o herramientas disponibles); en los puntos sí/no, las del contrato. */
  readonly options: readonly string[];
  /** Opciones marcadas porque su último intento falló (D1 y D2 lo dicen en el criterio). */
  readonly failed: readonly string[];
  /** Las preguntas que hizo ROOT: son la receta `prod` de este caso. */
  readonly captured: Questions;
  /** Lo que respondió el modelo a las preguntas de ROOT. La decisión se calcula con los umbrales de hoy (`prodOutcome`). */
  readonly prod: { readonly answers: Answers };
  readonly origin: { readonly trace: string; readonly seq: number; readonly at: number; readonly taskId: string };
  /** Conjunto del caso: lo da la carpeta de donde se lee (`data/<source>/<split>/`). */
  /** La colección: `real`, `synthetic` o el nombre de una carpeta extra (`GH`). La pone `loadCases`. */
  readonly folder?: string;
  readonly source?: Source;
  readonly split?: Split;
  /**
   * Lo que ROOT sabía al decidir y no está en la consulta. `excluded`: herramientas que ROOT sacó por fallar (D2 / `tool_switch`). `reversible`: la escritura revisada se
   * puede deshacer por completo (en D3, la zona de duda aprueba).
   */
  readonly flags?: { readonly excluded?: readonly string[]; readonly reversible?: boolean };
  /**
   * Lo que dice la traza para etiquetar, sin confirmar: una etiqueta propuesta (lo que pasó después salió bien o la respuesta fue muy segura) o, con `label` nulo, solo
   * una pista para revisar (la llamada siguiente falló).
   */
  readonly proposal: { readonly label: string | null; readonly why: string } | null;
}

/** La opción correcta de un caso. `accept`: varias aceptables; `ambiguous`: no puntúa. */
export interface Label {
  readonly id: string;
  readonly label: string | null;
  readonly accept?: readonly string[];
  readonly ambiguous?: boolean;
  /** `user` (confirmada en la UI), `claude` (puesta por Claude leyendo el caso; cuenta como confirmada y se puede corregir en la UI) o `proposal` (sin confirmar). */
  readonly source: "user" | "claude" | "proposal";
  readonly note?: string;
  readonly at: string;
}

/** El contrato de ROOT en un punto de decisión. */
export interface Point {
  readonly id: PointId;
  readonly about: string;
  /** Las etiquetas posibles de un caso (lo que puede ser correcto). */
  labels(c: Case): readonly string[];
  /** Las señales que necesita `decide`. */
  signals(c: Case): readonly string[];
  /** Zonas de producción por señal (de `decisionPoints.ts`); vacío si el punto elige la más probable. */
  readonly zones: Zones;
  /** Señales a partir de las respuestas de las preguntas de producción (lo que hace ROOT hoy). */
  prodSignals(a: Answers, c: Case): Signals;
  /** La decisión final de ROOT con estas señales y zonas: una de `labels` o una salida de duda (`doubtOutcomes`). */
  decide(s: Signals, z: Zones, c: Case): string;
  /** Salidas que no son una opción: ROOT escala o pregunta. Cuentan como duda, no como error. */
  readonly doubtOutcomes: readonly string[];
  /**
   * Costo de un error: elegir `got` cuando era `want`. En los puntos sí/no sale de `cost` de `decisionPoints.ts` (alto = 3, bajo = 1); en los de elegir una opción vale 1.
   */
  cost(want: string, got: string): number;
}

/** Cómo se pregunta y cómo se decide en un punto. Lo único que una prueba cambia. */
export interface Recipe {
  readonly point: PointId;
  readonly name: string;
  readonly about: string;
  /** Las preguntas, en una sola consulta con el estado del caso. */
  questions(c: Case): Questions;
  /** Señales a partir de las respuestas. Sin esto, las de producción (`Point.prodSignals`): sirve cuando la receta solo cambia textos. */
  combine?(a: Answers, c: Case): Signals;
  /** Zonas que cambia la receta; las demás, las de producción. */
  readonly zones?: Readonly<Record<string, Partial<Zone>>>;
}
