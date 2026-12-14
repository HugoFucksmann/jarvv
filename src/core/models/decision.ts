/**
 * Modelo de decisión — Adaptador HTTP real
 * Protocolo: `POST {decisionUrl}/v1/systemone` con `{ model, state, questions }` → `{ answers }`. El servidor es Ollama
 * local o, a futuro, una URL remota con el mismo contrato.
 *
 * - Integración HTTP real contra la URL configurada; sin simulaciones. Si el servicio no está configurado o no
 *   responde, lanza DecisionServiceUnavailableError.
 * - `chooseRoute` y `chooseTool` (contrato `IActionDecision`, contracts.ts) reciben el marco de `forRoute`, `reviewArgs`
 *   (Decisión 3) el de `forReview` y `verifyResult` (Decisión 4) el de `forVerify`.
 * - Tipos de pregunta implementados: `choice` y `noul`. El contrato también define `score`; no se usa ni se implementa.
 * - Validación de la respuesta en un solo punto (parseResponse); el resto del código confía en ella.
 * - Las respuestas `noul` se devuelven como probabilidades: el umbral y el veredicto son de `engine/call/verify.ts`.
 * - Transporte (reintento único en red/503, timeout, cancelación): models/transport.ts.
 */

import type { DecisionAnswer, DecisionAnswerChoice, DecisionAnswerNoul, DecisionQuestion, DecisionResponse } from "../types/decision.ts";
import type { TimeSpan } from "../types/audit.ts";
import type {
  CompletionDecision,
  CompletionDecisionInput,
  ContinuationDecision,
  ContinuationInput,
  IsAnswerDecision,
  IsAnswerInput,
  MessageRouteDecision,
  MessageRouteInput,
  DecisionTrace,
  FirstQueryDecision,
  FirstQueryInput,
  IActionDecision,
  ReviewDecision,
  ReviewDecisionInput,
  RouteDecision,
  RouteDecisionInput,
  ToolDecision,
  ToolDecisionInput,
  VerifyCheckKey,
  VerifyDecision,
  VerifyDecisionInput,
  CoverageDecision,
  CoverageDecisionInput,
  ItemKindDecision,
  ItemKindDecisionInput,
  DependencyDecision,
  DependencyDecisionInput,
  ReadSelectionDecision,
  ReadSelectionInput,
} from "../contracts.ts";
import { ARGS_REVIEWS, COMPLETION_KEY, VERIFY_CHECKS } from "../contracts.ts";
import { firstQueryKind } from "../types/firstQuery.ts";
import { isExecutableRoute } from "../types/routes.ts";
import type { ConfigSource, JarvisConfig } from "../config/schema.ts";
import { DECISION_PROMPTS } from "./prompts/decision.ts";
import { DecisionCache } from "./decisionCache.ts";
import {
  estimateTokens,
  postJson,
  type PostJsonResult,
  DecisionServiceUnavailableError,
  DecisionValidationError,
  TransportError,
} from "./transport.ts";
import { resolveModelTimeoutMs } from "../timeouts.ts";
import { isRecord, RequestAbortedError } from "../utils.ts";
import type { FragmentJudge, FragmentScores } from "../tools/judge.ts";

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
function choiceAnswer(response: DecisionResponse, key: string): DecisionAnswerChoice {
  const answer = response.answers[key];
  if (!("choice" in answer)) throw new DecisionValidationError(`Respuesta '${key}' inesperada: se esperaba tipo 'choice'.`);
  return answer;
}

function noulAnswer(response: DecisionResponse, key: string): DecisionAnswerNoul {
  const answer = response.answers[key];
  if (!("noul" in answer)) throw new DecisionValidationError(`Respuesta '${key}' inesperada: se esperaba tipo 'noul'.`);
  return answer;
}

/** Traza de una opción tomada sin consultar al modelo (había una sola). */
function shortcutTrace(choice: string, state: string): DecisionTrace {
  return {
    probabilities: { [choice]: 1 },
    rawInput: JSON.stringify({ state, single_option: choice }, null, 2),
    rawOutput: JSON.stringify({ choice, source: "single_option_shortcut" }, null, 2),
  };
}

/** La opción elegida de Decisión 1 como decisión del motor. `choice` ya es una de las ofrecidas. */
function routeDecisionOf(choice: string, trace: DecisionTrace, shortcut: boolean): RouteDecision {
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

type RawCallTrace = { rawInput: string; rawOutput: string; timing?: TimeSpan };
const DECISION_VALIDATION_PREFIX = "[Decision 2.0 Validation] ";

function withRaw(err: unknown, raw: RawCallTrace): never {
  if (err instanceof DecisionValidationError && err.raw === undefined) {
    const msg = err.message.startsWith(DECISION_VALIDATION_PREFIX) ? err.message.slice(DECISION_VALIDATION_PREFIX.length) : err.message;
    throw new DecisionValidationError(msg, err.overflow, raw);
  }
  throw err;
}

/** Fragmentos que se puntúan en una misma consulta al modelo (una pregunta `noul` por fragmento). */
/** Fragmentos por consulta del juez (una pregunta `noul` cada uno). */
export const JUDGE_BATCH = 5;

export class Decision20Engine implements IActionDecision, FragmentJudge {
  /**
   * `prompts`: los constructores de las preguntas de cada decisión; por defecto los de producción (el laboratorio de evaluación pasa otros).
   * `cache`: respuestas ya validadas entre tareas (`decisionCache.ts`); sin ella se consulta siempre (el eval y los scripts miden así la latencia real).
   */
  constructor(
    private readonly getConfig: ConfigSource,
    private readonly prompts: typeof DECISION_PROMPTS = DECISION_PROMPTS,
    private readonly cache: DecisionCache | null = null,
  ) { }

  /**
   * Invoca `system_one` sobre el endpoint real. Devuelve las respuestas ya validadas contra `questions`
   * y los crudos de entrada/salida para depuración.
   */
  async systemOne(
    state: string,
    questions: Record<string, DecisionQuestion>,
    options?: { signal?: AbortSignal }
  ): Promise<DecisionResponse> {
    const config = this.getConfig();
    if (!config.decisionUrl) {
      throw new DecisionServiceUnavailableError(
        "La URL de Decision 2.0 no está configurada. Configure la URL HTTP en la barra de configuración.",
        undefined,
        false,
      );
    }

    const payload = { state, questions };

    // Guarda de contexto sobre el payload completo (los `criteria` viajan dentro de `questions`).
    const estimated = estimateTokens(JSON.stringify(payload));
    if (estimated > config.decisionMaxContext) {
      throw new DecisionValidationError(
        `Desbordamiento de contexto: ~${estimated} tokens superan el límite de ${config.decisionMaxContext}.`,
        true
      );
    }

    const { url, body } = buildDecisionRequest(config, payload);

    const cacheKey = this.cache === null ? null : DecisionCache.keyOf(url, config.decisionModel, payload);
    if (cacheKey !== null) {
      const cached = this.cache?.get(cacheKey);
      if (cached !== undefined) {
        if (options?.signal?.aborted) throw new RequestAbortedError();
        return { answers: { ...cached.answers }, rawInput: JSON.stringify(payload, null, 2), rawOutput: cached.rawOutput, timing: { startedAt: Date.now(), durationMs: 0 } };
      }
    }

    let result: PostJsonResult;
    const startedAt = Date.now();
    const decisionTimeout = resolveModelTimeoutMs(config, config.decisionModel, "decision");
    try {
      result = await postJson({ url, body, timeoutMs: decisionTimeout, signal: options?.signal });
    } catch (err) {
      if (err instanceof TransportError) {
        throw new DecisionServiceUnavailableError(
          err.kind === "timeout"
            ? `Timeout (${decisionTimeout}ms) esperando a Decision 2.0 en ${url}`
            : `No fue posible conectar con Decision 2.0 en ${url}. Verifique que el servicio esté en ejecución. ${err.message}`,
          err
        );
      }
      throw err; // RequestAbortedError
    }

    if (!result.ok) {
      throw new DecisionServiceUnavailableError(
        `HTTP ${result.status} (${result.statusText}): ${result.text.slice(0, 300)}`
      );
    }

    const rawInput = JSON.stringify(payload, null, 2);
    const timing: TimeSpan = { startedAt, durationMs: Date.now() - startedAt };
    let answers: Record<string, DecisionAnswer>;
    try {
      answers = parseResponse(result.text, questions);
    } catch (err) {
      withRaw(err, { rawInput, rawOutput: result.text, timing });
    }
    if (cacheKey !== null) this.cache?.set(cacheKey, { answers, rawOutput: result.text });
    return {
      answers,
      rawInput,
      rawOutput: result.text,
      timing,
    };
  }

  /**
   * Decisión 1: ruta de la siguiente acción entre las ofrecidas (`input.routes`). Con una sola opción no hay decisión que
   * tomar y se omite la consulta; sin opciones es un defecto de quien llama (el motor cierra el paso con `no_tools` antes).
   * Las rutas salen de las constantes.
   */
  async chooseRoute(input: RouteDecisionInput, signal?: AbortSignal): Promise<RouteDecision> {
    const { state, questions } = this.prompts.buildRouteChoice(input);
    const question = questions.route;
    const options = question.type === "choice" ? Object.keys(question.criteria) : [];
    if (options.length === 0) throw new Error("chooseRoute: no hay opciones que ofrecer.");

    if (options.length === 1) {
      const choice = options[0];
      return routeDecisionOf(choice, shortcutTrace(choice, state), true);
    }

    const response = await this.systemOne(state, questions, { signal });
    try {
      const { choice, probabilities } = choiceAnswer(response, "route");

      const trace = { probabilities, rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing };
      // `parseResponse` validó la pertenencia a `criteria`; `routeDecisionOf` solo estrecha el tipo.
      return routeDecisionOf(choice, trace, false);
    } catch (err) {
      withRaw(err, { rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing });
    }
  }

  /**
   * Decisión 2: herramienta dentro de la ruta elegida. Con una sola herramienta no hay decisión que tomar y se omite la
   * consulta.
   */
  async chooseTool(input: ToolDecisionInput, signal?: AbortSignal): Promise<ToolDecision> {
    const { tools } = input;
    if (tools.length === 0) throw new Error("chooseTool: no hay herramientas candidatas.");

    if (tools.length === 1) {
      const tool = tools[0];
      return {
        action: "tool",
        tool,
        shortcut: true,
        probabilities: { [tool.name]: 1 },
        rawInput: JSON.stringify({ state: input.step, single_tool: tool.name }, null, 2),
        rawOutput: JSON.stringify({ choice: tool.name, source: "single_tool_shortcut" }, null, 2),
      };
    }

    const { state, questions } = this.prompts.buildToolChoice(input);

    const response = await this.systemOne(state, questions, { signal });
    try {
      const { choice, probabilities } = choiceAnswer(response, "selected_tool");

      const trace = { probabilities, rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing };
      const selected = tools.find((t) => t.name === choice);
      if (!selected) throw new DecisionValidationError(`Decision #2: la herramienta '${choice}' no está entre las candidatas.`);
      return { action: "tool", tool: selected, ...trace };
    } catch (err) {
      withRaw(err, { rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing });
    }
  }

  /**
   * Decisión 3: revisión de la llamada candidata. Una pregunta con tres opciones (aprobar o el escenario del rechazo);
   * siempre se consulta, porque nunca hay una sola opción.
   */
  async reviewArgs(input: ReviewDecisionInput, signal?: AbortSignal): Promise<ReviewDecision> {
    const { state, questions } = this.prompts.buildArgsReview(input);

    const response = await this.systemOne(state, questions, { signal });
    try {
      const { choice, probabilities } = choiceAnswer(response, "review");

      // `parseResponse` validó la pertenencia a `criteria`; aquí solo se estrecha el tipo.
      const review = ARGS_REVIEWS.find((r) => r === choice);
      if (review === undefined) throw new DecisionValidationError(`Decision #3: resultado '${choice}' desconocido.`);
      return { review, probabilities, rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing };
    } catch (err) {
      withRaw(err, { rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing });
    }
  }

  /**
   * Decisión 4: verificación del resultado de la llamada evaluada, con el criterio del paso (`forVerify`). Una pregunta
   * `noul` por cada entrada de `VERIFY_CHECKS`; devuelve sus probabilidades sin umbral: el veredicto es de `verdictOf`.
   */
  async verifyResult(input: VerifyDecisionInput, signal?: AbortSignal): Promise<VerifyDecision> {
    const { state, questions } = this.prompts.buildResultVerification(input);

    const response = await this.systemOne(state, questions, { signal });
    try {
      const known = input.known ?? {};
      const answers = Object.fromEntries(VERIFY_CHECKS.map(({ key }) => [key, known[key] ?? noulAnswer(response, key).noul])) as Record<VerifyCheckKey, number>;

      return { answers, rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing };
    } catch (err) {
      withRaw(err, { rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing });
    }
  }

  /**
   * Decisión 5: con la lista de pendientes vacía, ¿la solicitud completa ya está cumplida? Una pregunta `noul` (`COMPLETION_KEY`); devuelve su probabilidad sin umbral:
   * el cierre lo decide `confirmCompletion` (`engine/task/completion.ts`).
   */
  async checkCompletion(input: CompletionDecisionInput, signal?: AbortSignal): Promise<CompletionDecision> {
    const { state, questions } = this.prompts.buildCompletionCheck(input);

    const response = await this.systemOne(state, questions, { signal });
    try {
      const requestComplete = noulAnswer(response, COMPLETION_KEY).noul;
      return { requestComplete, rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing };
    } catch (err) {
      withRaw(err, { rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing });
    }
  }

  /**
   * D0, primera consulta de una tarea: ¿charla, una acción o varias? Dos preguntas sobre la solicitud (`kind` y `multi`); el código decide con los
   * umbrales de `types/firstQuery.ts` (`firstQueryKind`), no con el `choice` del modelo.
   */
  async firstQuery(input: FirstQueryInput, signal?: AbortSignal): Promise<FirstQueryDecision> {
    const { state, questions } = this.prompts.buildFirstQuery(input);

    const response = await this.systemOne(state, questions, { signal });
    try {
      const { probabilities } = choiceAnswer(response, "kind");
      const multi = noulAnswer(response, "multi").noul;
      const kind = firstQueryKind(probabilities.chat, multi);
      return { kind, probabilities, multi, rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing };
    } catch (err) {
      withRaw(err, { rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing });
    }
  }

  /**
   * Dependencias entre ítems de la lista: una pregunta `noul` por cada ítem de atrás del fallido (`b{i}`), en una sola consulta. Devuelve las probabilidades sin umbral:
   * qué ítems quedan bloqueados lo decide `engine/task/dependencies.ts`.
   */
  async checkDependencies(input: DependencyDecisionInput, signal?: AbortSignal): Promise<DependencyDecision> {
    const { state, questions } = this.prompts.buildDependencies(input);

    const response = await this.systemOne(state, questions, { signal });
    try {
      const dependent = input.items.map((_, i) => noulAnswer(response, `b${i}`).noul);
      return { dependent, rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing };
    } catch (err) {
      withRaw(err, { rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing });
    }
  }

  /**
   * Elección de lecturas: una pregunta `noul` por lectura candidata (`r{i}`), en una sola consulta. Devuelve las probabilidades sin umbral: cuáles se muestran lo decide
   * `engine/call/readSelection.ts`.
   */
  async selectReads(input: ReadSelectionInput, signal?: AbortSignal): Promise<ReadSelectionDecision> {
    const { state, questions } = this.prompts.buildReadSelection(input);

    const response = await this.systemOne(state, questions, { signal });
    try {
      const relevance = input.reads.map((_, i) => noulAnswer(response, `r${i}`).noul);
      return { relevance, rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing };
    } catch (err) {
      withRaw(err, { rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing });
    }
  }

  /**
   * Cobertura de la primera lista de pendientes: una pregunta `noul` (`covers`). Devuelve la probabilidad sin umbral; el umbral lo aplica `confirmCompletion`; se registra además en la traza
   * (`engine/task/listCoverage.ts`).
   */
  async checkCoverage(input: CoverageDecisionInput, signal?: AbortSignal): Promise<CoverageDecision> {
    const { state, questions } = this.prompts.buildCoverage(input);

    const response = await this.systemOne(state, questions, { signal });
    try {
      const covers = noulAnswer(response, "covers").noul;
      return { covers, rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing };
    } catch (err) {
      withRaw(err, { rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing });
    }
  }

  /**
   * Tipo de los ítems del plan: una `choice` `gather` / `act` por ítem (`k{i}`), en una sola consulta. Devuelve la probabilidad de `gather` sin umbral: la aplica el punto
   * `item_kind` (`engine/task/plan.ts`).
   */
  async classifyItems(input: ItemKindDecisionInput, signal?: AbortSignal): Promise<ItemKindDecision> {
    const { state, questions } = this.prompts.buildItemKind(input);
    const response = await this.systemOne(state, questions, { signal });
    try {
      const gather = input.items.map((_, i) => {
        const answer = choiceAnswer(response, `k${i}`);
        return answer.probabilities.gather ?? (answer.choice === "gather" ? 1 : 0);
      });
      return { gather, rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing };
    } catch (err) {
      withRaw(err, { rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing });
    }
  }

  /**
   * Hilo: ¿el pedido nuevo continúa la tarea anterior? Una pregunta `noul` (`follow`); devuelve su probabilidad sin umbral: lo decide `detectContinuation` (`engine/task/classify.ts`)
   * con `CONTINUATION_APPROVE`.
   */
  async continuation(input: ContinuationInput, signal?: AbortSignal): Promise<ContinuationDecision> {
    const { state, questions } = this.prompts.buildContinuation(input);

    const response = await this.systemOne(state, questions, { signal });
    try {
      const follows = noulAnswer(response, "follow").noul;
      return { follows, rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing };
    } catch (err) {
      withRaw(err, { rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing });
    }
  }

  /** Sesión: ¿el mensaje responde la pregunta abierta? Probabilidad de `answers`, sin umbral: la aplica el punto `is_answer`. */
  async isAnswer(input: IsAnswerInput, signal?: AbortSignal): Promise<IsAnswerDecision> {
    const { state, questions } = this.prompts.buildIsAnswer(input);
    const response = await this.systemOne(state, questions, { signal });
    try {
      return { answers: noulAnswer(response, "answers").noul, rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing };
    } catch (err) {
      withRaw(err, { rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing });
    }
  }

  /** Sesión: a dónde va un mensaje con una tarea en curso. Probabilidades de las cuatro opciones; el margen lo juzga el punto `message_route`. */
  async routeMessage(input: MessageRouteInput, signal?: AbortSignal): Promise<MessageRouteDecision> {
    const { state, questions } = this.prompts.buildMessageRoute(input);
    const response = await this.systemOne(state, questions, { signal });
    try {
      const { probabilities } = choiceAnswer(response, "route");
      const p = (k: string): number => probabilities[k] ?? 0;
      return {
        probabilities: { correction: p("correction"), status: p("status"), chat: p("chat"), new_request: p("new_request") },
        rawInput: response.rawInput,
        rawOutput: response.rawOutput,
        timing: response.timing,
      };
    } catch (err) {
      withRaw(err, { rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing });
    }
  }

  /**
   * Puntúa fragmentos de texto ajeno contra una pregunta (`FragmentJudge`, lo usa `web_search`): una pregunta `noul` por fragmento, en lotes de `JUDGE_BATCH`.
   * El texto de la pregunta lo arma `DECISION_PROMPTS.buildFragmentJudge` (el fragmento es no confiable: lo único que sale de él es una probabilidad).
   */
  async score(need: string, fragments: readonly string[], signal?: AbortSignal): Promise<FragmentScores> {
    // Con la lista vacía no hay consulta que aborte: sin este chequeo una llamada ya cancelada devolvía un resultado normal.
    if (signal?.aborted) throw new RequestAbortedError();
    const t0 = Date.now();
    const probabilities: number[] = [];
    const inputs: string[] = [];
    const outputs: string[] = [];
    for (let start = 0; start < fragments.length; start += JUDGE_BATCH) {
      const batch = fragments.slice(start, start + JUDGE_BATCH);
      const { state, questions } = this.prompts.buildFragmentJudge({ need, fragments: batch });
      const response = await this.systemOne(state, questions, { signal });
      try {
        for (let i = 0; i < batch.length; i++) probabilities.push(noulAnswer(response, `f${i}`).noul);
      } catch (err) {
        withRaw(err, { rawInput: response.rawInput, rawOutput: response.rawOutput, timing: response.timing });
      }
      inputs.push(response.rawInput);
      outputs.push(response.rawOutput);
    }
    return { probabilities, rawInput: inputs.join("\n"), rawOutput: outputs.join("\n"), durationMs: Date.now() - t0 };
  }
}

// ───────────────────────── Validación de la respuesta ─────────────────────────
// Funciones sueltas y exportadas: el eval valida con el mismo código que producción (por pregunta, para tolerar una mal formada).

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