/**
 * eval/core/questions.ts
 *
 * Decisiones con varias preguntas en un mismo request. Un request de decisión puede llevar más de una
 * pregunta (las del caso más las que agrega una variante). Este módulo:
 *
 *  1. parsea cada pregunta por separado: una respuesta mal formada afecta solo a su pregunta;
 *  2. arma un `QuestionResult` por clave, con la respuesta, la esperada y si acertó;
 *  3. evalúa las preguntas adicionales contra `expect.answers`, con checks propios (`q_<clave>_…`).
 *
 * La pregunta principal (la que alimenta la salida canónica de la etapa) sigue evaluándose con los graders de la
 * etapa; acá solo se registra, para poder cruzarla con las demás.
 */

import { NOUL_APPROVE, upperLevelsMass, VERIFY_APPROVE, validateAnswer } from "./contract.ts";
import { getStage } from "./stages/index.ts";
import type { DecisionStageEntry } from "./stages/types.ts";
import type {
  AnswerExpects,
  Case,
  ChoiceQ,
  DecisionRequest,
  DecisionStage,
  GraderCollector,
  QuestionResult,
  ScoreQ,
} from "./types.ts";
import { parseAnswers } from "./variants/labels.ts";
import type { ParsedAnswer } from "./variants/labels.ts";

const YES = "yes";
const NO = "no";

/** Valida una pregunta `choice` con el código de producción; devuelve el motivo si la respuesta no sirve. */
function readChoice(
  key: string,
  a: unknown,
  q: ChoiceQ,
): { answer: string; probabilities: Record<string, number> } | string {
  try {
    const v = validateAnswer(key, q, a);
    return "choice" in v ? { answer: v.choice, probabilities: v.probabilities } : "la respuesta no es de tipo choice";
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Valida una pregunta `noul` con el código de producción; devuelve el motivo si la respuesta no sirve. */
function readNoul(key: string, a: unknown): number | string {
  try {
    const v = validateAnswer(key, { type: "noul", instructions: "" }, a);
    return "noul" in v ? v.noul : "la respuesta no es de tipo noul";
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Valida una pregunta `score` con el código de producción; devuelve el motivo si la respuesta no sirve. */
function readScore(
  key: string,
  a: unknown,
  q: ScoreQ,
): { score: number; probabilities: Record<string, number>; upperMass?: number } | string {
  try {
    const v = validateAnswer(key, q, a);
    if (!("score" in v)) return "la respuesta no es de tipo score";
    const upperMass = upperLevelsMass(v, q.criteria.length);
    return {
      score: v.score,
      probabilities: v.probabilities,
      ...(upperMass !== null ? { upperMass } : {}),
    };
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

function explicitExpected(a: AnswerExpects[string] | undefined, type: "choice" | "noul" | "score"): string | null {
  if (!a) return null;
  if (type === "choice") return typeof a.choice === "string" ? a.choice : null;
  if (type === "score") return typeof a.score === "number" ? String(a.score) : null;
  return typeof a.yes === "boolean" ? (a.yes ? YES : NO) : null;
}

export interface BuildQuestionsInput {
  rawOutput: string;
  /** Request ya armado con los prompts de la variante: define qué preguntas se enviaron. */
  sentReq: DecisionRequest;
  stage: DecisionStage;
  /** `expect` del caso. */
  expect: Record<string, unknown>;
  /** Etiqueta canónica esperada de la etapa (de `entry.label`). */
  canonicalExpected: string | null;
  /** Caso completo (opcional, para umbrales o bindings dependientes de `meta`/request). */
  fc?: Case;
}

/** Un `QuestionResult` por cada pregunta enviada. Nunca lanza: los errores quedan en la pregunta afectada. */
export function buildQuestionResults(input: BuildQuestionsInput): Record<string, QuestionResult> {
  const { rawOutput, sentReq, stage, expect, canonicalExpected, fc } = input;
  const out: Record<string, QuestionResult> = {};

  let answers: Record<string, ParsedAnswer> | undefined;
  let globalError: string | undefined;
  try {
    answers = parseAnswers(rawOutput);
  } catch (e) {
    globalError = e instanceof Error ? e.message : String(e);
  }

  const entry = getStage(stage) as DecisionStageEntry<unknown, Record<string, unknown>>;
  const bindings = entry.mainQuestionBindings(sentReq, canonicalExpected, expect, fc);
  const explicit = (expect.answers ?? {}) as AnswerExpects;

  for (const [key, q] of Object.entries(sentReq.questions)) {
    const binding = bindings.find((b) => b.question === key);
    const role: "main" | "extra" = binding ? "main" : "extra";
    // La principal se espera según la etapa; una extra, según `expect.answers`.
    const expected = binding ? binding.expected : explicitExpected(explicit[key], q.type);

    const res: QuestionResult = { type: q.type, role, answer: null, expected, correct: null };
    const raw = answers?.[key];

    if (globalError !== undefined) {
      res.error = globalError;
    } else if (q.type === "choice") {
      const r = readChoice(key, raw, q);
      if (typeof r === "string") {
        res.error = r;
      } else {
        res.answer = r.answer;
        res.probabilities = r.probabilities;
      }
    } else if (q.type === "noul") {
      const r = readNoul(key, raw);
      if (typeof r === "string") {
        res.error = r;
      } else {
        res.noul = r;
        const cutoff =
          explicit[key]?.threshold ??
          entry.noulThreshold?.(key, fc) ??
          (key in VERIFY_APPROVE ? VERIFY_APPROVE[key as keyof typeof VERIFY_APPROVE] : NOUL_APPROVE);
        res.answer = r >= cutoff ? YES : NO;
      }
    } else {
      const r = readScore(key, raw, q);
      if (typeof r === "string") {
        res.error = r;
      } else {
        res.score = r.score;
        res.probabilities = r.probabilities;
        if (r.upperMass !== undefined) res.upperMass = r.upperMass;
        const level = Math.max(0, Math.min(q.criteria.length - 1, Math.round(r.score)));
        res.answer = String(level);
      }
    }

    // Con expectativa, no responder es un error de la pregunta (no se descarta del denominador).
    if (binding?.match) {
      res.correct = binding.match(res);
    } else if (expected !== null) {
      res.correct = res.answer === expected;
    }
    out[key] = res;
  }
  return out;
}

/**
 * Evalúa las preguntas adicionales contra `expect.answers`. Un check por pregunta (`q_<clave>_…`), de modo que
 * cada una falla y se reporta por separado. La principal no se evalúa acá (la cubren los graders de la etapa).
 */
export function gradeExtraQuestions(
  results: Record<string, QuestionResult>,
  expectAnswers: AnswerExpects | undefined,
  col: GraderCollector,
): void {
  for (const [key, want] of Object.entries(expectAnswers ?? {})) {
    const r = results[key];
    if (!r) {
      // La pregunta no viajó en este request (p. ej. la agrega otra variante): no hay nada que medir.
      col.soft(
        `q_${key}_sent`,
        false,
        `Se esperaba respuesta para la pregunta '${key}' pero el request no la incluye; no se evaluó.`,
      );
      continue;
    }
    if (r.role === "main") continue; // ya evaluada por la etapa

    const target = r.expected ?? "(sin expectativa exacta)";
    if (r.answer === null) {
      col.check(
        `q_${key}_match`,
        false,
        `Pregunta '${key}': sin respuesta válida (${r.error ?? "desconocido"}); se esperaba '${target}'.`,
      );
      continue;
    }

    if (r.expected !== null) {
      col.check(
        `q_${key}_match`,
        r.answer === r.expected,
        `Pregunta '${key}': respuesta '${r.answer}' difiere de la esperada '${target}'.`,
      );
    } else if (r.type === "score") {
      col.check(
        `q_${key}_valid`,
        r.score !== undefined && Number.isFinite(r.score),
        `Pregunta '${key}': respuesta score sin valor numérico.`,
      );
    }

    if (r.type === "score") {
      if (want.minScore !== undefined) {
        col.check(
          `q_${key}_min_score`,
          r.score !== undefined && r.score >= want.minScore,
          `Pregunta '${key}': score ${r.score?.toFixed(3) ?? "?"} menor al mínimo ${want.minScore}.`,
        );
      }
      if (want.maxScore !== undefined) {
        col.check(
          `q_${key}_max_score`,
          r.score !== undefined && r.score <= want.maxScore,
          `Pregunta '${key}': score ${r.score?.toFixed(3) ?? "?"} mayor al máximo ${want.maxScore}.`,
        );
      }
      if (want.minUpperMass !== undefined) {
        col.check(
          `q_${key}_min_upper_mass`,
          r.upperMass !== undefined && Number.isFinite(r.upperMass) && r.upperMass >= want.minUpperMass,
          `Pregunta '${key}': upperMass ${r.upperMass?.toFixed(3) ?? "?"} menor al mínimo ${want.minUpperMass}.`,
        );
      }
    }

    if (want.minProbability !== undefined) {
      const prob = r.type === "noul" ? r.noul : r.probabilities?.[r.expected ?? ""];
      if (prob === undefined || !Number.isFinite(prob)) {
        col.check(
          `q_${key}_min_probability`,
          false,
          `Pregunta '${key}': se pidió probabilidad mínima ${want.minProbability} pero la salida no la trae.`,
        );
      } else {
        col.check(
          `q_${key}_min_probability`,
          prob >= want.minProbability,
          `Pregunta '${key}': probabilidad ${prob.toFixed(3)} menor al mínimo ${want.minProbability}.`,
        );
      }
    }
  }
}
