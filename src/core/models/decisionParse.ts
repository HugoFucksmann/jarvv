/** Lectura y validación de las respuestas del modelo de decisión. */

import type { DecisionAnswer, DecisionQuestion } from "../types/decision.ts";
import { DecisionValidationError } from "./transport.ts";
import { isRecord } from "../utils.ts";

/** El objeto `answers` de la respuesta cruda de Decision: JSON válido con esa clave. */
export function parseAnswersObject(raw: string): Record<string, unknown> {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new DecisionValidationError("La respuesta de Decision 2.0 no es un JSON válido.");
  }
  if (!isRecord(data) || !isRecord(data.answers)) {
    throw new DecisionValidationError("La respuesta de Decision 2.0 no contiene la clave 'answers'.");
  }
  return data.answers;
}

/**
 * Valida la respuesta de UNA pregunta (según su tipo, por forma y sin exigir un campo `type`):
 * - choice: `choice` existe en `criteria`; `probabilities` se conserva solo con valores numéricos.
 * - noul: número en [0, 1].
 * - score: `score` (nivel esperado, de 0 a niveles - 1) y `probabilities` por nivel (se conservan solo los valores numéricos).
 */
export function validateAnswer(key: string, question: DecisionQuestion, ans: unknown): DecisionAnswer {
  if (!isRecord(ans)) {
    throw new DecisionValidationError(`La respuesta no incluye la pregunta '${key}'.`);
  }
  switch (question.type) {
    case "choice": {
      const choice = ans.choice;
      if (typeof choice !== "string" || !Object.hasOwn(question.criteria, choice)) {
        throw new DecisionValidationError(
          `'${key}': opción ${JSON.stringify(choice)} fuera de las permitidas (${Object.keys(question.criteria).join(", ")}).`
        );
      }
      const probabilities = isRecord(ans.probabilities)
        ? Object.fromEntries(Object.entries(ans.probabilities).filter((e): e is [string, number] => typeof e[1] === "number"))
        : {};
      return { choice, probabilities };
    }
    case "noul": {
      const noul = ans.noul;
      if (typeof noul !== "number" || !(noul >= 0 && noul <= 1)) {
        throw new DecisionValidationError(`'${key}': 'noul' debe ser un número en [0, 1].`);
      }
      return { noul };
    }
    case "score": {
      const score = ans.score;
      // `score` es el nivel esperado sobre la escala (de 0 a niveles - 1), no un valor normalizado.
      if (typeof score !== "number" || !(score >= 0 && score <= question.criteria.length - 1 + 1e-6)) {
        throw new DecisionValidationError(`'${key}': 'score' debe ser un número entre 0 y ${question.criteria.length - 1}.`);
      }
      const probabilities = isRecord(ans.probabilities)
        ? Object.fromEntries(Object.entries(ans.probabilities).filter((e): e is [string, number] => typeof e[1] === "number"))
        : {};
      return { score, probabilities };
    }
    default: {
      const _exhaustive: never = question;
      throw new DecisionValidationError(`Tipo de pregunta desconocido en '${key}': ${String((_exhaustive as { type?: unknown }).type)}`);
    }
  }
}

/** Único punto de validación de una consulta completa: todas las preguntas enviadas deben venir bien respondidas. */
export function parseResponse(raw: string, questions: Record<string, DecisionQuestion>): Record<string, DecisionAnswer> {
  const given = parseAnswersObject(raw);
  const answers: Record<string, DecisionAnswer> = {};
  for (const [key, question] of Object.entries(questions)) answers[key] = validateAnswer(key, question, given[key]);
  return answers;
}
