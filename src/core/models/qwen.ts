/**
 * JARVIS Core — Cliente del modelo generativo (LLM, API OpenAI-compatible)
 *
 * - POST {qwenUrl}/v1/chat/completions con structured outputs (json_schema) y parser tolerante como red de
 *   seguridad. Los argumentos de tools MCP usan json_object: sus schemas son dinámicos.
 * - Etapas (contrato `EngineLLM`, contracts.ts), todas desde las vistas del contexto: `generatePendingFromView` (lista de
 *   pendientes), `generateArgumentsFromView`, `generateQuestion` (texto de la pregunta al usuario) y `generateFinalFromView` (respuesta final).
 * - Thinking por etapa: arguments y question = false; final_response = config.thinking.
 * - Reintentos: red y HTTP 503 en models/transport; salida inválida o truncada: 1 reintento aquí, con el error
 *   previo en el prompt, más presupuesto de tokens y temperatura 0.3. Timeout y cancelación nunca se reintentan.
 * - Nada se infiere en silencio: una lista de pendientes con un ítem que no es texto o está vacío invalida la salida; si
 *   persiste tras el reintento, `LLMValidationError` y quien ejecuta decide.
 */

import { interactive } from "./lane.ts";
import { chatCompletionsUrl } from "./chatUrl.ts";
import { BUDGET } from "../budget.ts";
import type { ArgumentsGenerationResult, FailedAttempt } from "../types/arguments.ts";
import type { ProviderTool } from "../types/provider.ts";
import type { TimeSpan } from "../types/audit.ts";
import type { ConfigSource } from "../config/schema.ts";
import { PROMPTS, retryNote } from "./prompts/generative.ts";
import type { ArgsFromViewInput, EngineLLM, FinalFromViewInput, FinalGenerationResult, PendingFromViewInput, PendingGenerationResult, ReplaceFromViewInput, ReplaceGenerationResult, QuestionGenerationResult, QuestionInput, FindingInput, FindingResult, MemoryFactInput, MemoryFactProposal, ChatInput, ChatReply, ReplanInput, ReplanResult } from "../contracts.ts";
import { argumentsStageRequest, BASE_TEMPERATURE, finalStageRequest, pendingStageRequest, replaceStageRequest, findingStageRequest, replanStageRequest, memoryFactStageRequest, chatStageRequest, questionStageRequest, RETRY_TEMPERATURE, RETRY_TOKEN_FACTOR, TRUNCATED } from "./stageRequests.ts";
import type { PromptSet, StageRequest } from "./stageRequests.ts";
import { estimateTokens, postJson, type PostJsonResult, LLMServiceUnavailableError, LLMValidationError, TransportError } from "./transport.ts";
import { resolveModelTimeoutMs } from "../timeouts.ts";
import { rawOf, ok, fail, MIN_COMPLETION_TOKENS } from "./llmTypes.ts";
import type { LlmDispatchResult, DispatchOptions, ValidatedDispatch } from "./llmTypes.ts";
import { stripThink, validateArgs, parsePendingList, parseObjectOutput, readCompletion, withoutQuestions } from "./llmParse.ts";
export { stripThink, parseJsonObject, validateArgs, parsePendingList, withoutQuestions } from "./llmParse.ts";
export { MIN_COMPLETION_TOKENS } from "./llmTypes.ts";

/** El campo `tell` de la lista o de la reescritura: los textos no vacíos (otra forma o la ausencia, nada). No invalida la salida: lo esencial es la lista. */
function tellOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((t): t is string => typeof t === "string" && t.trim() !== "").map((t) => t.trim()) : [];
}

export class QwenEngine implements EngineLLM {
  /** `prompts`: los textos de cada etapa; por defecto los de producción (el laboratorio de evaluación pasa otros). */
  constructor(
    private readonly getConfig: ConfigSource,
    private readonly prompts: PromptSet = PROMPTS,
  ) { }

  private resolveUrl(raw: string): string {
    const result = chatCompletionsUrl(raw);
    if (result.ok) return result.url;
    throw new LLMServiceUnavailableError(
      result.reason === "empty"
        ? "La URL de Qwen no está configurada. Configúrela en la barra de configuración."
        : `La URL de Qwen debe ser la base del servidor o terminar en /v1/chat/completions (recibido: ${result.base}). Los endpoints /generate y /api/chat ya no se admiten.`,
      undefined,
      undefined,
      false,
    );
  }

  /**
   * Tokens de salida que se pueden pedir sin desbordar el contexto. Ollama recorta en silencio el prompt que no cabe y
   * puede perder el SYSTEM, así que un prompt sin margen de salida se rechaza antes de enviarlo.
   */
  private reserveCompletionTokens(o: DispatchOptions, numCtx: number): number {
    const promptEstimate = estimateTokens(o.system) + estimateTokens(o.user);
    const available = numCtx - promptEstimate;
    if (available < MIN_COMPLETION_TOKENS) {
      throw new LLMValidationError(
        `El prompt de '${o.stage}' (~${promptEstimate} tokens) no deja espacio de salida en el contexto de ${numCtx} tokens.`,
        undefined,
        undefined,
        true // desborde: no se envió nada y repetir no sirve
      );
    }
    const maxTokens = Math.min(o.maxTokens, available);
    if (maxTokens < o.maxTokens) {
      console.warn(`[Qwen] stage=${o.stage} max_tokens reducido ${o.maxTokens} -> ${maxTokens} por límite de contexto (${numCtx}).`);
    }
    return maxTokens;
  }

  private buildRequestBody(o: DispatchOptions, model: string, maxTokens: number): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model,
      messages: [
        { role: "system", content: o.system },
        { role: "user", content: o.user },
      ],
      temperature: o.temperature,
      max_tokens: maxTokens,
      stream: false,
      reasoning_effort: o.thinking ? "low" : "none",
      // Mantiene el modelo cargado entre tareas (Ollama lo acepta también en /v1/chat/completions).
      keep_alive: this.getConfig().modelKeepAlive,
    };
    if (o.schema) {
      body.response_format = {
        type: "json_schema",
        json_schema: { name: o.stage, strict: false, schema: o.schema },
      };
    } else if (o.json) {
      body.response_format = { type: "json_object" };
    }
    return body;
  }

  /** Una petición de inferencia. No valida el contenido. */
  private async dispatchPrompt(o: DispatchOptions): Promise<LlmDispatchResult> {
    const config = this.getConfig();
    const url = this.resolveUrl(config.qwenUrl);
    const maxTokens = this.reserveCompletionTokens(o, config.qwenNumCtx);

    const body = this.buildRequestBody(o, config.qwenModel, maxTokens);
    const rawInput = JSON.stringify(body, null, 2);

    const t0 = Date.now();
    const elapsed = (): TimeSpan => ({ startedAt: t0, durationMs: Date.now() - t0 });
    const timeoutMs = resolveModelTimeoutMs(config, config.qwenModel, o.thinking ? "qwenThinking" : "qwen");
    let result: PostJsonResult;
    try {
      result = await postJson({ url, body: JSON.stringify(body), timeoutMs, signal: o.signal });
    } catch (err) {
      if (err instanceof TransportError) {
        throw new LLMServiceUnavailableError(
          err.kind === "timeout"
            ? `Timeout (${timeoutMs}ms) esperando a Qwen en ${url}`
            : `No fue posible conectar con Qwen en ${url}. Verifique que el servidor esté activo. ${err.message}`,
          err,
          { rawInput, timing: elapsed() }
        );
      }
      throw err;
    }

    if (!result.ok) {
      throw new LLMServiceUnavailableError(
        `HTTP ${result.status} (${result.statusText}): ${result.text.slice(0, 300)}`,
        undefined,
        { rawInput, timing: elapsed() }
      );
    }

    let data: unknown;
    try {
      data = JSON.parse(result.text);
    } catch {
      // No se puede garantizar que un cuerpo ilegible no traiga pensamiento: solo se registra su tamaño.
      throw new LLMValidationError("La respuesta de Qwen no es un JSON legible.", { rawInput, rawOutput: `[respuesta no legible: ${result.text.length} caracteres]` });
    }

    const { content, finishReason, promptTokens, completionTokens, rawOutput } = readCompletion(data);
    const truncated = finishReason === "length";

    if (promptTokens + completionTokens >= config.qwenNumCtx) {
      console.warn(`[Qwen] stage=${o.stage} agotó el contexto (${promptTokens + completionTokens}/${config.qwenNumCtx}); el servidor pudo recortar el prompt.`);
    }

    return { content, truncated, rawInput, rawOutput, timing: elapsed() };
  }

  /**
   * Petición + validación con la política unificada de salida inválida: un reintento con el error
   * previo en el prompt, 1.5x tokens y temperatura 0.3. Si vuelve a fallar, LLMValidationError con el crudo.
   */
  private async dispatchValidated<T>(o: ValidatedDispatch<T>): Promise<{ value: T; res: LlmDispatchResult; failed: FailedAttempt[] }> {
    let previousError: string | undefined;
    let last: LlmDispatchResult | undefined;
    const failed: FailedAttempt[] = [];

    const retries = BUDGET.invalidResponseRetries;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const retry = attempt > 0;
      const res = await this.dispatchPrompt({
        stage: o.stage,
        system: o.system,
        user: o.user + retryNote(previousError),
        json: o.json,
        schema: o.schema,
        maxTokens: retry ? Math.ceil(o.maxTokens * RETRY_TOKEN_FACTOR) : o.maxTokens,
        thinking: retry ? (o.retryThinking ?? o.thinking) : o.thinking,
        temperature: retry ? Math.max(RETRY_TEMPERATURE, o.temperature ?? 0) : (o.temperature ?? BASE_TEMPERATURE),
        signal: o.signal,
      });
      last = res;

      const v = o.validate(res, attempt === retries);
      if (v.ok) return { value: v.value, res, failed };

      previousError = v.error;
      failed.push({ rawInput: res.rawInput, rawOutput: res.rawOutput, error: v.error, timing: res.timing });
      console.warn(`[Qwen] ${o.stage}: salida inválida (${v.error}); intento ${attempt + 1}/${retries + 1}`);
    }

    throw new LLMValidationError(
      `${o.stage}: ${previousError}`,
      last ? { rawInput: last.rawInput, rawOutput: last.rawOutput, timing: last.timing } : undefined,
      failed
    );
  }

  /** Argumentos desde la vista estructurada: validados contra el schema de la herramienta, con un reintento. */
  async generateArgumentsFromView(input: ArgsFromViewInput, signal?: AbortSignal): Promise<ArgumentsGenerationResult> {
    return this.runArguments(input.tool, argumentsStageRequest(input, this.getConfig(), this.prompts), signal);
  }

  /** Texto de la pregunta al usuario (`ask_user`). Salida vacía: un reintento aquí; si persiste, `LLMValidationError`. */
  async generateQuestion(input: QuestionInput, signal?: AbortSignal): Promise<QuestionGenerationResult> {
    // La pregunta al usuario va por el carril interactivo (doc 05 §7).
    const { value, res } = await interactive(() => this.dispatchValidated<string>({
      ...questionStageRequest(input, this.prompts),
      signal,
      validate: (r, isLast) => {
        const text = stripThink(r.content).trim();
        if (!text) return fail("salida vacía");
        if (!r.truncated) return ok(text);
        return isLast ? ok(text) : fail(TRUNCATED);
      },
    }));

    return { question: value, ...rawOf(res) };
  }

  /**
   * Lista de pendientes: un objeto `{ pending: string[] }`. Una lista vacía es válida (nada por hacer); un
   * ítem que no es texto o está vacío es salida inválida y se repite una vez.
   */
  async generatePendingFromView(input: PendingFromViewInput, signal?: AbortSignal): Promise<PendingGenerationResult> {
    const { value, res } = await this.dispatchValidated<{ list: string[]; tell: string[] }>({
      ...pendingStageRequest(input, this.prompts),
      signal,
      validate: (r) => {
        const out = parseObjectOutput(r);
        if (!out.ok) return out;
        const parsed = parsePendingList(out.value.pending);
        return "error" in parsed ? fail(parsed.error) : ok({ list: parsed.pending, tell: tellOf(out.value.tell) });
      },
    });
    return { pending: value.list, tell: value.tell, ...rawOf(res) };
  }

  /**
   * Reescritura del ítem fallido: un objeto `{ replace: string[] }`. Una lista vacía es válida (el ítem no se puede hacer); un ítem que no es texto o está vacío es salida
   * inválida y se repite una vez.
   */
  async generateReplaceFromView(input: ReplaceFromViewInput, signal?: AbortSignal): Promise<ReplaceGenerationResult> {
    const { value, res } = await this.dispatchValidated<{ list: string[]; tell: string[] }>({
      ...replaceStageRequest(input, this.prompts),
      signal,
      validate: (r) => {
        const out = parseObjectOutput(r);
        if (!out.ok) return out;
        const parsed = parsePendingList(out.value.replace, "replace");
        return "error" in parsed ? fail(parsed.error) : ok({ list: parsed.pending, tell: tellOf(out.value.tell) });
      },
    });
    return { replace: value.list, tell: value.tell, ...rawOf(res) };
  }

  /** Replanteo de lo pendiente por una nota del usuario: `{ remaining: string[] }` (puede ser vacía). Otra forma es salida inválida y se repite una vez. */
  async generateReplan(input: ReplanInput, signal?: AbortSignal): Promise<ReplanResult> {
    const { value, res } = await this.dispatchValidated<string[]>({
      ...replanStageRequest(input, this.prompts),
      signal,
      validate: (r) => {
        const out = parseObjectOutput(r);
        if (!out.ok) return out;
        const raw = out.value.remaining;
        if (!Array.isArray(raw) || !raw.every((x) => typeof x === "string")) return fail("remaining: se esperaba una lista de textos");
        return ok(raw.map((x) => x.trim()).filter((x) => x !== ""));
      },
    });
    return { remaining: value, ...rawOf(res) };
  }

  /** Propuesta de memoria: `{ key, value }` (ambos texto) o ambos `null`. Otra forma es salida inválida y se repite una vez. */
  async proposeMemoryFact(input: MemoryFactInput, signal?: AbortSignal): Promise<MemoryFactProposal> {
    const { value, res } = await interactive(() =>
      this.dispatchValidated<{ key: string; value: string } | null>({
        ...memoryFactStageRequest(input, this.prompts),
        signal,
        validate: (r) => {
          const out = parseObjectOutput(r);
          if (!out.ok) return out;
          const { key, value: v } = out.value;
          if (key === null || v === null) return ok(null);
          if (typeof key !== "string" || typeof v !== "string") return fail('"key" y "value" deben ser texto o null');
          return key.trim() === "" || v.trim() === "" ? ok(null) : ok({ key: key.trim(), value: v.trim() });
        },
      }),
    );
    return { fact: value, ...rawOf(res) };
  }

  /** Charla: con una tarea en curso (`task`) o sin ella (`null`, la respuesta de una tarea que D0 clasificó como charla). Texto corto. */
  async generateChat(input: ChatInput, signal?: AbortSignal): Promise<ChatReply> {
    const { value, res } = await interactive(() =>
      this.dispatchValidated<string>({
        ...chatStageRequest(input, this.prompts),
        signal,
        validate: (r) => {
          // Con una tarea en curso no pregunta (la respuesta no tendría a dónde volver); sin tarea, la respuesta del usuario es un pedido nuevo.
          const text = input.task === null ? stripThink(r.content).trim() : withoutQuestions(stripThink(r.content));
          return text === "" ? fail("salida vacía o solo preguntas") : ok(text);
        },
      }),
    );
    return { response: value, ...rawOf(res) };
  }

  /** Hallazgo de un ítem `gather`: `{ finding: string | null }`. Un texto vacío cuenta como `null`; otra forma es salida inválida y se repite una vez. */
  async extractFinding(input: FindingInput, signal?: AbortSignal): Promise<FindingResult> {
    const { value, res } = await this.dispatchValidated<string | null>({
      ...findingStageRequest(input, this.prompts),
      signal,
      validate: (r) => {
        const out = parseObjectOutput(r);
        if (!out.ok) return out;
        const finding = out.value.finding;
        if (finding === null || (typeof finding === "string" && finding.trim() === "")) return ok(null);
        return typeof finding === "string" ? ok(finding.trim()) : fail('"finding" debe ser texto o null');
      },
    });
    return { finding: value, ...rawOf(res) };
  }

  /** LLM 3 desde la vista: respuesta final. Misma política de salida vacía o truncada que `generateFinalResponse`. */
  async generateFinalFromView(input: FinalFromViewInput, signal?: AbortSignal): Promise<FinalGenerationResult> {
    const { value, res } = await this.dispatchValidated<string>({
      ...finalStageRequest(input, this.getConfig(), this.prompts),
      signal,
      validate: (r, isLast) => {
        const text = stripThink(r.content);
        if (!text) return fail("salida vacía");
        if (!r.truncated) return ok(text);
        return isLast ? ok(`${text}\n\n[Respuesta truncada por el límite de tokens]`) : fail(TRUNCATED);
      },
    });
    return { response: value, ...rawOf(res) };
  }

  /** Núcleo común de la generación de argumentos: despacho, validación contra el schema de la herramienta y reintento. */
  private async runArguments(tool: ProviderTool, request: StageRequest, signal?: AbortSignal): Promise<ArgumentsGenerationResult> {
    const inputSchema = tool.inputSchema;
    const required = inputSchema.required ?? [];

    const { value, res, failed } = await this.dispatchValidated<Record<string, unknown>>({
      ...request,
      signal,
      validate: (r) => {
        const out = parseObjectOutput(r);
        if (!out.ok) return out;
        const parsed = out.value;
        // null en un parámetro opcional equivale a "no usado".
        for (const k of Object.keys(parsed)) {
          if (parsed[k] === null && !required.includes(k)) delete parsed[k];
        }
        const problem = validateArgs(parsed, inputSchema);
        return problem ? fail(problem) : ok(parsed);
      },
    });

    return { args: value, ...rawOf(res), failedAttempts: failed };
  }
}
