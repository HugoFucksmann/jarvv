/** Armado de la consulta al modelo de decisión y de sus resultados a partir de las respuestas. */

import type { DecisionAnswerChoice, DecisionAnswerNoul, DecisionResponse } from "../types/decision.ts";
import type { DecisionTrace, RouteDecision } from "../contracts.ts";
import { isExecutableRoute } from "../types/routes.ts";
import type { JarvisConfig } from "../config/schema.ts";
import { DecisionValidationError } from "./transport.ts";
import { isRecord } from "../utils.ts";

/** URL y body serializado de la consulta: `/v1/systemone` sobre `decisionUrl`, con el modelo configurado. */
export function buildDecisionRequest(
  config: JarvisConfig,
  payload: { state: string; questions: Record<string, unknown> }
): { url: string; body: string } {
  const base = config.decisionUrl.replace(/\/+$/, "");
  const url = base.endsWith("/v1/systemone") ? base : `${base}/v1/systemone`;
  return { url, body: JSON.stringify({ model: config.decisionModel, ...payload, keep_alive: config.modelKeepAlive }) };
}

/**
 * Respuesta de `key` con el tipo esperado. `parseResponse` ya garantizó la forma: el chequeo solo estrecha el tipo.
 */
export function choiceAnswer(response: DecisionResponse, key: string): DecisionAnswerChoice {
  const answer = response.answers[key];
  if (!("choice" in answer)) throw new DecisionValidationError(`Respuesta '${key}' inesperada: se esperaba tipo 'choice'.`);
  return answer;
}

export function noulAnswer(response: DecisionResponse, key: string): DecisionAnswerNoul {
  const answer = response.answers[key];
  if (!("noul" in answer)) throw new DecisionValidationError(`Respuesta '${key}' inesperada: se esperaba tipo 'noul'.`);
  return answer;
}

/** Traza de una opción tomada sin consultar al modelo (había una sola). */
export function shortcutTrace(choice: string, state: string): DecisionTrace {
  return {
    probabilities: { [choice]: 1 },
    rawInput: JSON.stringify({ state, single_option: choice }, null, 2),
    rawOutput: JSON.stringify({ choice, source: "single_option_shortcut" }, null, 2),
  };
}

/** La opción elegida de Decisión 1 como decisión del motor. `choice` ya es una de las ofrecidas. */
export function routeDecisionOf(choice: string, trace: DecisionTrace, shortcut: boolean): RouteDecision {
  if (!isExecutableRoute(choice)) {
    throw new DecisionValidationError(`Decision #1: opción '${choice}' no es una ruta ejecutable.`);
  }
  return shortcut ? { action: "route", route: choice, shortcut: true, ...trace } : { action: "route", route: choice, ...trace };
}

/**
 * Une las respuestas crudas de varias consultas hechas en paralelo para una misma etapa (el libro de requisitos hace una por tipo de evidencia) en UNA sola con la forma de
 * cualquier otra (`{ model, answers, usage }`): así la traza la interpreta como a las demás, con el modelo, los tokens y las respuestas de todas. Las claves de `answers` no se
 * pisan (cada consulta tiene las suyas) y los tokens se suman. Si alguna no tiene esa forma, se devuelven los textos tal cual, uno por línea.
 */
export function mergeResponseTexts(texts: readonly string[]): string {
  const answers: Record<string, unknown> = {};
  let model: unknown;
  let inputTokens = 0;
  let outputTokens = 0;
  let counted = false;
  for (const text of texts) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return texts.join("\n");
    }
    if (!isRecord(parsed) || !isRecord(parsed.answers)) return texts.join("\n");
    Object.assign(answers, parsed.answers);
    model ??= parsed.model;
    if (isRecord(parsed.usage)) {
      counted = true;
      inputTokens += Number(parsed.usage.input_tokens) || 0;
      outputTokens += Number(parsed.usage.output_tokens) || 0;
    }
  }
  return JSON.stringify({
    ...(model === undefined ? {} : { model }),
    answers,
    ...(counted ? { usage: { input_tokens: inputTokens, output_tokens: outputTokens } } : {}),
  });
}
