/**
 * eval/auto/patchVariant.ts
 *
 * Variantes de etapas de DECISIÓN armadas por código. El modelo optimizador solo escribe textos (instrucción de cada pregunta,
 * descripción de cada opción y una nota de estado); este módulo valida esos textos y genera el archivo `.ts` de la variante, que
 * envuelve la función de producción (`DECISION_PROMPTS.<fn>`) y reemplaza solo esos textos. El modelo no escribe código.
 */

import { COMPAT_PROMPTS as PROMPTS } from "../core/contract.ts";
import { loadDatasets, type RawDatasetCache } from "../core/datasets.ts";
import type { DecisionRequest, StageName } from "../core/types.ts";
import type { Variant } from "../core/variants/types.ts";

export type CriteriaPatch = Record<string, string> | string[];

export interface PromptPatch {
  /** Pregunta → instrucción nueva. */
  instructions?: Record<string, string>;
  /** Pregunta → criterios nuevos (`{ opcion: texto }` en `choice`/`noul`, `string[]` o `{ indice: texto }` en `score`). */
  criteria?: Record<string, CriteriaPatch>;
  /** Línea breve que se antepone al estado. */
  stateNote?: string;
}

export interface QuestionShape {
  key: string;
  type: "choice" | "noul" | "score";
  /** Opciones válidas: claves en `choice`, `["true", "false"]` en `noul`, o índices `"0".."N-1"` en `score`. */
  options: string[];
  /** Solo `noul`: indica si el prompt base ya define `criteria: { true, false }`. */
  hasCriteria?: boolean;
}

/** Parte fija de una instrucción que cambia de un caso a otro: lo de antes y lo de después del texto propio del caso. */
export interface DynamicSplit {
  before: string;
  after: string;
}

export interface DecisionShape {
  questions: QuestionShape[];
  /** Preguntas cuya instrucción incluye texto propio de cada caso (p. ej. el fragmento a juzgar): el texto editable lleva `{{DATA}}` en su lugar. */
  dynamic?: Record<string, DynamicSplit>;
}

/** Marcador del texto propio de cada caso dentro de una instrucción editable. */
export const DATA_MARK = "{{DATA}}";

/** Preguntas `f0`, `f1`… son la misma pregunta repetida: se editan juntas bajo `f*`. */
export function groupOf(key: string): string {
  return /\d+$/.test(key) ? `${key.replace(/\d+$/, "")}*` : key;
}

/**
 * Si los textos difieren entre casos, separa lo fijo (prefijo y sufijo comunes, cortados en un salto de línea o un espacio para no entrar
 * en el texto de un caso) de lo que cambia. Devuelve undefined si todos son iguales.
 */
export function splitDynamic(texts: readonly string[]): DynamicSplit | undefined {
  const unique = [...new Set(texts)];
  if (unique.length < 2) return undefined;
  const minLen = Math.min(...unique.map((x) => x.length));
  let p = 0;
  while (p < minLen && unique.every((x) => x[p] === unique[0][p])) p++;
  let s = 0;
  while (s < minLen - p && unique.every((x) => x[x.length - 1 - s] === unique[0][unique[0].length - 1 - s])) s++;
  const head = unique[0].slice(0, p);
  const nl = head.lastIndexOf("\n");
  const sp = head.lastIndexOf(" ");
  // Si el prefijo es un texto completo (el más corto), no se corta: lo que sigue en los otros es lo propio del caso.
  if (p < minLen) p = nl >= 0 ? nl + 1 : sp >= 0 ? sp + 1 : 0;
  const tail = unique[0].slice(unique[0].length - s);
  const tnl = tail.indexOf("\n");
  const tsp = tail.indexOf(" ");
  if (p + s < minLen || s < minLen) s = tnl >= 0 ? s - tnl : tsp >= 0 ? s - tsp : 0;
  return { before: unique[0].slice(0, p), after: s > 0 ? unique[0].slice(unique[0].length - s) : "" };
}

export const PATCH_LIMITS = { instruction: 1200, criterion: 500, stateNote: 500 } as const;

/** Todos los requests de decisión de la etapa, armados con los prompts de `variant` (o los de producción). */
export function collectDecisionRequests(
  stage: StageName,
  datasetPaths: string[],
  variant?: Variant,
  rawCache?: RawDatasetCache,
): DecisionRequest[] {
  const out: DecisionRequest[] = [];
  for (const ds of loadDatasets(datasetPaths, { stages: [stage] }, variant, rawCache)) {
    for (const c of ds.cases) if (c.request.type === "decision") out.push(c.request);
  }
  return out;
}

/** Preguntas y opciones que existen en la etapa (unión sobre todos los casos; `f0`, `f1`… se agrupan en `f*`). */
export function shapeFromRequests(requests: readonly DecisionRequest[]): DecisionShape {
  const byKey = new Map<string, QuestionShape>();
  const texts = new Map<string, string[]>();
  for (const req of requests) {
    for (const [rawKey, q] of Object.entries(req.questions)) {
      const key = groupOf(rawKey);
      const existing = byKey.get(key);
      const entry: QuestionShape = existing ?? {
        key,
        type: q.type,
        options: q.type === "noul" ? ["true", "false"] : q.type === "score" ? q.criteria.map((_, i) => String(i)) : [],
        ...(q.type === "noul" ? { hasCriteria: Boolean(q.criteria) } : {}),
      };
      if (q.type === "choice") {
        for (const opt of Object.keys(q.criteria)) if (!entry.options.includes(opt)) entry.options.push(opt);
      } else if (q.type === "noul" && q.criteria) {
        entry.hasCriteria = true;
      } else if (q.type === "score" && q.criteria.length > entry.options.length) {
        entry.options = q.criteria.map((_, i) => String(i));
      }
      byKey.set(key, entry);
      const list = texts.get(key);
      if (list) list.push(q.instructions);
      else texts.set(key, [q.instructions]);
    }
  }
  const dynamic: Record<string, DynamicSplit> = {};
  for (const [key, list] of texts) {
    const split = splitDynamic(list);
    if (split) dynamic[key] = split;
  }
  return { questions: [...byKey.values()], ...(Object.keys(dynamic).length > 0 ? { dynamic } : {}) };
}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function checkText(value: unknown, max: number, where: string, errors: string[], optionNames: readonly string[] = []): string | null {
  if (typeof value !== "string" || value.trim() === "") {
    errors.push(`${where}: must be a non-empty text.`);
    return null;
  }
  const text = value.replace(/\r\n/g, "\n").trim();
  if (text.length > max) {
    errors.push(`${where}: has ${text.length} characters and the maximum is ${max}.`);
    return null;
  }
  const rule = decisionRuleIn(text, optionNames);
  if (rule !== undefined) {
    errors.push(`${where}: ${rule} Describe what the option covers; do not tell the model which option to pick.`);
    return null;
  }
  return text;
}

/** Palabras de prioridad: una descripción define qué cubre una opción, no cuál tiene precedencia. */
const PRIORITY_RE = /\b(?:prioriti[sz]e[sd]?|takes? precedence|precedence|overrides?|prefer(?:red|ably)?)\b/i;

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Si el texto le dice al modelo qué opción elegir en vez de describir qué cubre cada una, el motivo; si no, `undefined`. Se detecta nombrar una opción
 * con su identificador (entre comillas o comillas invertidas; los identificadores con guion bajo, también sueltos) y las palabras de prioridad.
 */
export function decisionRuleIn(text: string, optionNames: readonly string[]): string | undefined {
  for (const name of new Set(optionNames)) {
    const quoted = new RegExp(`(['"\`])${escapeRe(name)}\\1`);
    const bare = name.includes("_") ? new RegExp(`(?<![\\w])${escapeRe(name)}(?![\\w])`) : undefined;
    if (quoted.test(text) || bare?.test(text)) return `it names the option '${name}' by its identifier.`;
  }
  const priority = PRIORITY_RE.exec(text);
  if (priority) return `it sets a priority between options ("${priority[0]}").`;
  return undefined;
}

/**
 * Valida lo que escribió el modelo contra las preguntas y opciones reales de la etapa. Los errores van en inglés para devolvérselos
 * tal cual al optimizador en el pedido de reparación.
 */
export function patchFromRaw(
  raw: { instructions?: unknown; criteria?: unknown; state_note?: unknown },
  shape: DecisionShape,
): { patch?: PromptPatch; errors: string[] } {
  const errors: string[] = [];
  const patch: PromptPatch = {};
  const keys = shape.questions.map((q) => q.key);
  const known = (key: string): QuestionShape | undefined => shape.questions.find((q) => q.key === key);
  // Solo los identificadores de `choice` se bloquean por nombre: en `noul`/`score` hablar de `true`/`false` o niveles es válido.
  const choiceOptionNames = shape.questions.filter((q) => q.type === "choice").flatMap((q) => q.options);

  if (raw.instructions !== undefined && raw.instructions !== null) {
    if (!isRec(raw.instructions)) {
      errors.push("`instructions` must be an object {question: text}.");
    } else {
      for (const [key, value] of Object.entries(raw.instructions)) {
        if (!known(key)) {
          errors.push(`instructions.${key}: the question does not exist (valid questions: ${keys.join(", ")}).`);
          continue;
        }
        const text = checkText(value, PATCH_LIMITS.instruction, `instructions.${key}`, errors, choiceOptionNames);
        if (text !== null && shape.dynamic?.[key] && text.split(DATA_MARK).length !== 2) {
          errors.push(`instructions.${key}: must contain \`${DATA_MARK}\` exactly once, where the text of each case goes (as in the current text).`);
        } else if (text !== null) {
          patch.instructions ??= {};
          patch.instructions[key] = text;
        }
      }
    }
  }

  if (raw.criteria !== undefined && raw.criteria !== null) {
    if (!isRec(raw.criteria)) {
      errors.push("`criteria` must be an object {question: {option: text} | string[]}.");
    } else {
      for (const [key, options] of Object.entries(raw.criteria)) {
        const q = known(key);
        if (!q) {
          errors.push(`criteria.${key}: the question does not exist (valid questions: ${keys.join(", ")}).`);
          continue;
        }
        if (q.type === "score") {
          if (Array.isArray(options)) {
            if (options.length !== q.options.length) {
              errors.push(`criteria.${key}: score criteria array must have ${q.options.length} levels (got ${options.length}).`);
              continue;
            }
            const levels: string[] = [];
            let allValid = true;
            for (let i = 0; i < options.length; i++) {
              const text = checkText(options[i], PATCH_LIMITS.criterion, `criteria.${key}.${i}`, errors, choiceOptionNames);
              if (text === null) allValid = false;
              else levels.push(text);
            }
            if (allValid) {
              patch.criteria ??= {};
              patch.criteria[key] = levels;
            }
            continue;
          }
          if (!isRec(options)) {
            errors.push(`criteria.${key}: for a score question, provide a ${q.options.length}-item array or an object {index: text}.`);
            continue;
          }
          for (const [option, value] of Object.entries(options)) {
            if (!q.options.includes(option)) {
              errors.push(`criteria.${key}.${option}: the level index does not exist (valid levels: ${q.options.join(", ")}).`);
              continue;
            }
            const text = checkText(value, PATCH_LIMITS.criterion, `criteria.${key}.${option}`, errors, choiceOptionNames);
            if (text !== null) {
              patch.criteria ??= {};
              const bucket = isRec(patch.criteria[key]) ? (patch.criteria[key] as Record<string, string>) : {};
              bucket[option] = text;
              patch.criteria[key] = bucket;
            }
          }
          continue;
        }

        if (!isRec(options)) {
          errors.push(`criteria.${key}: must be an object {option: text}.`);
          continue;
        }
        const bucket: Record<string, string> = {};
        let hasValid = false;
        for (const [option, value] of Object.entries(options)) {
          if (!q.options.includes(option)) {
            errors.push(`criteria.${key}.${option}: the option does not exist (valid options: ${q.options.join(", ")}).`);
            continue;
          }
          const text = checkText(value, PATCH_LIMITS.criterion, `criteria.${key}.${option}`, errors, choiceOptionNames);
          if (text !== null) {
            bucket[option] = text;
            hasValid = true;
          }
        }
        if (q.type === "noul" && q.hasCriteria === false && (bucket.true === undefined || bucket.false === undefined)) {
          errors.push(`criteria.${key}: this yes/no question has no default criteria, so provide both 'true' and 'false'.`);
          continue;
        }
        if (hasValid) {
          patch.criteria ??= {};
          patch.criteria[key] = { ...(isRec(patch.criteria[key]) ? (patch.criteria[key] as Record<string, string>) : {}), ...bucket };
        }
      }
    }
  }

  if (raw.state_note !== undefined && raw.state_note !== null && raw.state_note !== "") {
    const text = checkText(raw.state_note, PATCH_LIMITS.stateNote, "state_note", errors);
    if (text !== null) patch.stateNote = text;
  }

  if (errors.length === 0 && patch.instructions === undefined && patch.criteria === undefined && patch.stateNote === undefined) {
    errors.push("The variant changes nothing: write at least one instruction, one option description or `state_note`.");
  }
  return errors.length > 0 ? { errors } : { patch, errors };
}

/**
 * Archivo `.ts` de la variante: llama a la función de producción y reemplaza solo los textos del parche. Los textos se incrustan
 * con `JSON.stringify`, así que nada de lo que escriba el modelo se interpreta como código.
 */
export function buildPatchedVariantSource(opts: { promptKey: string; variantName: string; patch: PromptPatch; dynamic?: Record<string, DynamicSplit> }): string {
  const { promptKey, variantName, patch, dynamic } = opts;
  const exportFn =
    promptKey === "buildRequirementsCheck"
      ? `function ${promptKey}(data: Parameters<typeof DECISION_PROMPTS.${promptKey}>[0]): ReturnType<typeof DECISION_PROMPTS.${promptKey}> {
  const base = DECISION_PROMPTS.${promptKey}(data);
  return {
    types: patchInput(base.types),
    reads: patchInput(base.reads),
    deliverable: base.deliverable === null ? null : patchInput(base.deliverable),
  };
}`
      : `function ${promptKey}(data: Parameters<typeof DECISION_PROMPTS.${promptKey}>[0]): DecisionInput {
  const base = DECISION_PROMPTS.${promptKey}(data);
  return patchInput(base);
}`;

  return `import type { DecisionInput } from "../../../core/contract.ts";
import { COMPAT_DECISION_PROMPTS as DECISION_PROMPTS } from "../../../core/contract.ts";
import type { Variant } from "../../../core/variants/types.ts";

// Variante generada por código: la salida de producción (DECISION_PROMPTS.${promptKey}) con estos textos reemplazados.
interface Patch {
  instructions?: Record<string, string>;
  criteria?: Record<string, Record<string, string> | string[]>;
  stateNote?: string;
}

const PATCH: Patch = ${JSON.stringify(patch, null, 2)};

// Preguntas cuya instrucción lleva texto propio de cada caso: lo fijo de producción (antes y después) y el marcador donde va ese texto.
const DYNAMIC: Record<string, { before: string; after: string }> = ${JSON.stringify(dynamic ?? {}, null, 2)};
const DATA_MARK = "${DATA_MARK}";
const groupOf = (key: string): string => (/\\d+$/.test(key) ? \`\${key.replace(/\\d+$/, "")}*\` : key);

// Conserva la marca final entre corchetes que producción agrega a una opción (por ejemplo \`[the last attempt on this route failed]\`).
const MARKER = /\\s*(\\[[^\\]]*\\])\\s*$/;

function patchInput(base: DecisionInput): DecisionInput {
  const questions: DecisionInput["questions"] = {};
  for (const [key, question] of Object.entries(base.questions)) {
    const next = { ...question };
    const group = groupOf(key);
    const instructions = PATCH.instructions?.[group];
    const split = DYNAMIC[group];
    if (instructions !== undefined && split === undefined) next.instructions = instructions;
    if (instructions !== undefined && split !== undefined && question.instructions.startsWith(split.before) && question.instructions.endsWith(split.after)) {
      const data = question.instructions.slice(split.before.length, question.instructions.length - split.after.length);
      next.instructions = instructions.replace(DATA_MARK, () => data);
    }
    const criteria = PATCH.criteria?.[group];
    if (next.type === "choice" && criteria !== undefined && !Array.isArray(criteria)) {
      const merged: Record<string, string> = { ...next.criteria };
      for (const [option, text] of Object.entries(criteria)) {
        if (!(option in merged)) continue;
        const marker = MARKER.exec(merged[option]);
        merged[option] = marker ? \`\${text} \${marker[1]}\` : text;
      }
      (next as { criteria: Record<string, string> }).criteria = merged;
    } else if (next.type === "noul" && criteria !== undefined && !Array.isArray(criteria)) {
      const merged: Record<string, string> = { ...(next.criteria ?? {}) };
      for (const [option, text] of Object.entries(criteria)) {
        if (option !== "true" && option !== "false") continue;
        const marker = typeof merged[option] === "string" ? MARKER.exec(merged[option]) : null;
        merged[option] = marker ? \`\${text} \${marker[1]}\` : text;
      }
      if (typeof merged.true === "string" && typeof merged.false === "string") {
        next.criteria = { true: merged.true, false: merged.false };
      }
    } else if (next.type === "score" && criteria !== undefined) {
      if (Array.isArray(criteria) && criteria.length === next.criteria.length) {
        (next as { criteria: readonly string[] }).criteria = [...criteria];
      } else if (!Array.isArray(criteria)) {
        const levels = [...next.criteria];
        for (const [idxStr, text] of Object.entries(criteria)) {
          const idx = Number(idxStr);
          if (Number.isInteger(idx) && idx >= 0 && idx < levels.length) levels[idx] = text;
        }
        (next as { criteria: readonly string[] }).criteria = levels;
      }
    }
    questions[key] = next;
  }
  const state = PATCH.stateNote === undefined ? base.state : \`\${PATCH.stateNote}\\n\${base.state}\`;
  return { ...base, state, questions };
}

${exportFn}

const ${variantName}: Variant = {
  name: "${variantName}",
  mode: "prompt",
  prompts: { DECISION_PROMPTS: { ${promptKey} } },
};
export default ${variantName};
`;
}

const MARK_RE = /\s*\[[^\]]*\]\s*$/;

/**
 * Los textos vigentes de una variante (instrucciones y descripciones de TODAS las opciones que aparecen en los casos), tal como los recibe
 * el modelo evaluado. La marca dinámica final entre corchetes (por ejemplo «[the last attempt ... failed]») no es parte del texto base.
 */
export function patchFromRequests(requests: readonly DecisionRequest[]): PromptPatch {
  const texts: Record<string, string[]> = {};
  const criteria: Record<string, CriteriaPatch> = {};
  for (const req of requests) {
    for (const [rawKey, q] of Object.entries(req.questions)) {
      const key = groupOf(rawKey);
      texts[key] ??= [];
      texts[key].push(q.instructions);
      if (q.type === "choice") {
        const bucket = isRec(criteria[key]) ? (criteria[key] as Record<string, string>) : {};
        for (const [option, text] of Object.entries(q.criteria)) {
          // Preferir una aparición sin marca; si solo hay con marca, se la quita.
          if (bucket[option] === undefined || (MARK_RE.test(bucket[option]) && !MARK_RE.test(text))) bucket[option] = text.replace(MARK_RE, "");
        }
        criteria[key] = bucket;
      } else if (q.type === "noul" && q.criteria) {
        const bucket = isRec(criteria[key]) ? (criteria[key] as Record<string, string>) : {};
        for (const option of ["true", "false"] as const) {
          const text = q.criteria[option];
          if (bucket[option] === undefined || (MARK_RE.test(bucket[option]) && !MARK_RE.test(text))) bucket[option] = text.replace(MARK_RE, "");
        }
        criteria[key] = bucket;
      } else if (q.type === "score" && criteria[key] === undefined) {
        criteria[key] = [...q.criteria];
      }
    }
  }
  const instructions: Record<string, string> = {};
  for (const [key, list] of Object.entries(texts)) {
    const split = splitDynamic(list);
    instructions[key] = split ? `${split.before}${DATA_MARK}${split.after}` : list[0];
  }
  return { instructions, ...(Object.keys(criteria).length > 0 ? { criteria } : {}) };
}

/** Parche final = textos base con los cambios encima (lo que el modelo no escribe queda como en el base). */
export function mergePatch(base: PromptPatch, change: PromptPatch): PromptPatch {
  const instructions = { ...base.instructions, ...change.instructions };
  const criteria: Record<string, CriteriaPatch> = {};
  for (const key of new Set([...Object.keys(base.criteria ?? {}), ...Object.keys(change.criteria ?? {})])) {
    const b = base.criteria?.[key];
    const c = change.criteria?.[key];
    if (Array.isArray(c)) {
      criteria[key] = [...c];
    } else if (Array.isArray(b)) {
      const levels = [...b];
      if (c) {
        for (const [idxStr, text] of Object.entries(c)) {
          const idx = Number(idxStr);
          if (Number.isInteger(idx) && idx >= 0 && idx < levels.length) levels[idx] = text;
        }
      }
      criteria[key] = levels;
    } else {
      criteria[key] = { ...(b ?? {}), ...(c ?? {}) };
    }
  }
  const stateNote = change.stateNote ?? base.stateNote;
  return {
    ...(Object.keys(instructions).length > 0 ? { instructions } : {}),
    ...(Object.keys(criteria).length > 0 ? { criteria } : {}),
    ...(stateNote !== undefined ? { stateNote } : {}),
  };
}

/**
 * La nota de estado que una variante generada antepone al estado de producción, si la tiene. Se detecta comparando el estado del primer
 * caso contra el de producción; una variante escrita a mano con otro formato de estado no tiene nota.
 */
export function deriveStateNote(variantRequests: readonly DecisionRequest[], prodRequests: readonly DecisionRequest[]): string | undefined {
  const v = variantRequests[0];
  const p = prodRequests[0];
  if (!v || !p || v.state === p.state || !v.state.endsWith(`\n${p.state}`)) return undefined;
  const note = v.state.slice(0, v.state.length - p.state.length - 1);
  return note.trim() === "" ? undefined : note;
}

/** Los textos de `patch` en líneas legibles (lo que ve el optimizador). */
export function formatPatchTexts(patch: PromptPatch): string {
  const lines: string[] = [];
  for (const [key, text] of Object.entries(patch.instructions ?? {})) lines.push(`instructions.${key}: ${JSON.stringify(text)}`);
  for (const [key, options] of Object.entries(patch.criteria ?? {})) {
    if (Array.isArray(options)) {
      for (let i = 0; i < options.length; i++) lines.push(`criteria.${key}.${i}: ${JSON.stringify(options[i])}`);
    } else {
      for (const [option, text] of Object.entries(options)) lines.push(`criteria.${key}.${option}: ${JSON.stringify(text)}`);
    }
  }
  if (patch.stateNote !== undefined) lines.push(`state_note: ${JSON.stringify(patch.stateNote)}`);
  return lines.length > 0 ? lines.join("\n") : "(sin textos)";
}

export function formatCurrentTexts(requests: readonly DecisionRequest[], stateNote?: string): string {
  if (requests.length === 0) return "(sin casos)";
  return formatPatchTexts({ ...patchFromRequests(requests), ...(stateNote !== undefined ? { stateNote } : {}) });
}

/** Descripción de lo que se puede cambiar: preguntas y opciones válidas. */
export function formatShape(shape: DecisionShape): string {
  return shape.questions
    .map((q) => {
      const base =
        q.type === "choice"
          ? `- ${q.key} (opciones: ${q.options.join(", ")})`
          : q.type === "score"
            ? `- ${q.key} (escala de ${q.options.length} niveles: ${q.options.join(", ")})`
            : `- ${q.key} (sí/no; criterios: true, false)`;
      const group = q.key.endsWith("*") ? " Se aplica por igual a cada pregunta numerada de ese grupo." : "";
      const data = shape.dynamic?.[q.key] ? ` Su instrucción lleva \`${DATA_MARK}\` donde va el texto propio de cada caso: conservalo exactamente una vez.` : "";
      return `${base}.${group}${data}`;
    })
    .join("\n");
}

// ───────────────────────── Etapas generativas: solo el texto SYSTEM ─────────────────────────

/** Máximo del texto SYSTEM que puede escribir el modelo (el de producción más largo ronda los 2500 caracteres). */
export const SYSTEM_TEXT_MAX = 6000;

/** El texto SYSTEM vigente de una etapa generativa: el de `variant` si lo redefine, o el de producción. */
export function currentSystemText(promptKey: string, variant?: Variant): string {
  const own = (variant?.prompts as { PROMPTS?: Record<string, { SYSTEM?: unknown }> } | undefined)?.PROMPTS?.[promptKey]?.SYSTEM;
  if (typeof own === "string") return own;
  const prod = (PROMPTS as unknown as Record<string, { SYSTEM?: unknown }>)[promptKey]?.SYSTEM;
  return typeof prod === "string" ? prod : "";
}

/** Valida el texto SYSTEM que escribió el modelo. */
export function systemFromRaw(raw: unknown, current: string, requiredText: readonly string[] = []): { system?: string; error?: string } {
  if (typeof raw !== "string" || raw.trim() === "") return { error: "`system` debe ser un texto no vacío." };
  const text = raw.replace(/\r\n/g, "\n").trim();
  if (text.length > SYSTEM_TEXT_MAX) return { error: `\`system\` tiene ${text.length} caracteres y el máximo es ${SYSTEM_TEXT_MAX}.` };
  if (text === current.trim()) return { error: "`system` es igual al texto vigente: escribí una versión que cambie algo." };
  const missing = requiredText.filter((r) => !text.includes(r));
  if (missing.length > 0) return { error: `\`system\` debe conservar el formato de respuesta exigido: falta ${missing.map((m) => `«${m}»`).join(", ")}.` };
  return { system: text };
}

/**
 * Archivo `.ts` de una variante generativa: la vista de producción (`PROMPTS.<promptKey>`) con otro texto `SYSTEM`. El texto se incrusta con
 * `JSON.stringify`: nada de lo que escriba el modelo se interpreta como código.
 */
export function buildSystemVariantSource(opts: { promptKey: string; variantName: string; system: string }): string {
  const { promptKey, variantName, system } = opts;
  return `import { COMPAT_PROMPTS as PROMPTS } from "../../../core/contract.ts";
import type { Variant } from "../../../core/variants/types.ts";

// Variante generada por código: la vista de producción (PROMPTS.${promptKey}) con otro texto SYSTEM.
const SYSTEM: string = ${JSON.stringify(system)};

const ${variantName}: Variant = {
  name: "${variantName}",
  mode: "prompt",
  prompts: { PROMPTS: { ${promptKey}: { ...PROMPTS.${promptKey}, SYSTEM } } },
};
export default ${variantName};
`;
}
