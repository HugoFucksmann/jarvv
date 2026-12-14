/**
 * JARVIS Core — Validación de la configuración: construye un `JarvisConfig` a partir de datos sin garantías (el archivo, un parche de la API).
 * Función pura, sin disco ni estado: lo que no cumple la forma toma el valor de la base.
 */

import { isRecord } from "../utils.ts";
import type { BlacklistEntry } from "../policy/blacklist.ts";
import { DEFAULT_CONFIG } from "./defaults.ts";
import type { JarvisConfig, StdioServerConfig } from "./schema.ts";

/** `keep_alive` válido para Ollama: `-1`, `0` o una duración con unidad (`30m`, `2h`, `90s`); lo demás cae al valor por defecto. */
export const isKeepAlive = (v: unknown): v is string => typeof v === "string" && /^(?:-1|0|\d+(?:\.\d+)?(?:ms|s|m|h))$/.test(v.trim());
const keepAlive = (v: unknown, fallback: string): string => (isKeepAlive(v) ? v.trim() : fallback);

/** Un mapa `clave → milisegundos` (overrides de plazo): descarta lo que no sea un entero positivo y las claves vacías. */
export function timeoutMap(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (typeof v !== "object" || v === null || Array.isArray(v)) return out;
  for (const [key, value] of Object.entries(v)) {
    if (key.trim() !== "" && typeof value === "number" && Number.isInteger(value) && value > 0) out[key.trim()] = value;
  }
  return out;
}

/** Cadena recortada; "" es válido (p. ej. URL sin configurar). */
const text = (v: unknown, fallback: string): string =>
  typeof v === "string" ? v.trim() : fallback;

const nonEmptyText = (v: unknown, fallback: string): string =>
  typeof v === "string" && v.trim() ? v.trim() : fallback;

const positiveInt = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) && v >= 1 ? Math.floor(v) : fallback;

const nonNegativeInt = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : fallback;

const stringList = (v: unknown): string[] | undefined =>
  Array.isArray(v) && v.every((x) => typeof x === "string") ? [...(v as string[])] : undefined;

const stringRecord = (v: unknown): Record<string, string> | undefined =>
  isRecord(v) && Object.values(v).every((x) => typeof x === "string")
    ? { ...(v as Record<string, string>) }
    : undefined;

/** Entradas válidas de la lista negra (`tool` y `reason` con texto; `pattern` opcional); las demás se descartan. */
function blacklistEntries(v: unknown): BlacklistEntry[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: BlacklistEntry[] = [];
  for (const raw of v) {
    if (!isRecord(raw) || typeof raw.tool !== "string" || !raw.tool.trim() || typeof raw.reason !== "string" || !raw.reason.trim()) continue;
    const pattern = typeof raw.pattern === "string" && raw.pattern.trim() ? raw.pattern : undefined;
    const level = raw.level === "blocked" || raw.level === "sensitive" ? raw.level : undefined;
    out.push({ tool: raw.tool.trim(), reason: raw.reason.trim(), ...(pattern === undefined ? {} : { pattern }), ...(level === undefined ? {} : { level }) });
  }
  return out;
}

/** URL http(s) sin espacios; cualquier otra cosa (`file:`, vacío…) toma el valor de respaldo. */
const httpUrl = (v: unknown, fallback: string): string => {
  if (typeof v !== "string") return fallback;
  const value = v.trim().replace(/\/+$/, "");
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? value : fallback;
  } catch {
    return fallback;
  }
};

function normalizeServer(raw: unknown, base: StdioServerConfig): StdioServerConfig {
  const r = isRecord(raw) ? raw : {};
  const server: StdioServerConfig = {
    command: nonEmptyText(r.command, base.command),
    args: stringList(r.args) ?? [...base.args],
  };

  const env = stringRecord(r.env) ?? base.env;
  if (env) server.env = { ...env };

  const cwd = nonEmptyText(r.cwd, base.cwd ?? "");
  if (cwd) server.cwd = cwd;

  return server;
}

/**
 * Construye la configuración a partir de campos conocidos únicamente:
 * claves legadas o desconocidas (p. ej. `timeoutMs`, `windowsMcp`) se descartan.
 * Un valor ausente o inválido toma el de `base` (defaults al cargar; configuración vigente al actualizar).
 */
export function normalize(raw: unknown, base: JarvisConfig = DEFAULT_CONFIG): JarvisConfig {
  const r = isRecord(raw) ? raw : {};
  const t = isRecord(r.qwenMaxTokens) ? r.qwenMaxTokens : {};
  const d = base;

  return {
    qwenUrl: text(r.qwenUrl, d.qwenUrl),
    qwenModel: nonEmptyText(r.qwenModel, d.qwenModel),
    thinking: typeof r.thinking === "boolean" ? r.thinking : d.thinking,
    qwenNumCtx: positiveInt(r.qwenNumCtx, d.qwenNumCtx),
    qwenMaxTokens: {
      arguments: positiveInt(t.arguments, d.qwenMaxTokens.arguments),
      final: positiveInt(t.final, d.qwenMaxTokens.final),
    },
    modelKeepAlive: keepAlive(r.modelKeepAlive, d.modelKeepAlive),
    qwenTimeoutMs: positiveInt(r.qwenTimeoutMs, d.qwenTimeoutMs),
    qwenThinkingTimeoutMs: positiveInt(r.qwenThinkingTimeoutMs, d.qwenThinkingTimeoutMs),
    decisionUrl: text(r.decisionUrl, d.decisionUrl),
    decisionModel: nonEmptyText(r.decisionModel, d.decisionModel),
    decisionMaxContext: positiveInt(r.decisionMaxContext, d.decisionMaxContext),
    decisionTimeoutMs: positiveInt(r.decisionTimeoutMs, d.decisionTimeoutMs),
    modelUnavailablePauseMaxMs: nonNegativeInt(r.modelUnavailablePauseMaxMs, d.modelUnavailablePauseMaxMs),
    allowedDirectories: stringList(r.allowedDirectories) ?? [...d.allowedDirectories],
    freeSearchMcp: normalizeServer(r.freeSearchMcp, d.freeSearchMcp),
    providerTimeoutMs: positiveInt(r.providerTimeoutMs, d.providerTimeoutMs),
    toolTimeoutsMs: timeoutMap(r.toolTimeoutsMs),
    modelTimeoutsMs: timeoutMap(r.modelTimeoutsMs),
    runCommandDefaultWaitSec: positiveInt(r.runCommandDefaultWaitSec, d.runCommandDefaultWaitSec),
    runCommandMaxWaitSec: positiveInt(r.runCommandMaxWaitSec, d.runCommandMaxWaitSec),
    webJudgeTimeoutMs: positiveInt(r.webJudgeTimeoutMs, d.webJudgeTimeoutMs),
    sseKeepAliveMs: positiveInt(r.sseKeepAliveMs, d.sseKeepAliveMs),
    shutdownDrainMs: positiveInt(r.shutdownDrainMs, d.shutdownDrainMs),
    traceEnabled: typeof r.traceEnabled === "boolean" ? r.traceEnabled : d.traceEnabled,
    traceDir: nonEmptyText(r.traceDir, d.traceDir),
    refsDir: nonEmptyText(r.refsDir, d.refsDir),
    retentionDays: nonNegativeInt(r.retentionDays, d.retentionDays),
    logRetentionDays: nonNegativeInt(r.logRetentionDays, d.logRetentionDays),
    retentionMaxMb: nonNegativeInt(r.retentionMaxMb, d.retentionMaxMb),
    blacklist: blacklistEntries(r.blacklist) ?? d.blacklist.map((e) => ({ ...e })),
    autoMode: typeof r.autoMode === "boolean" ? r.autoMode : d.autoMode,
    closeByListCoverage: typeof r.closeByListCoverage === "boolean" ? r.closeByListCoverage : d.closeByListCoverage,
    webSearchUseJudge: typeof r.webSearchUseJudge === "boolean" ? r.webSearchUseJudge : d.webSearchUseJudge,
    claudeCodeEnabled: typeof r.claudeCodeEnabled === "boolean" ? r.claudeCodeEnabled : d.claudeCodeEnabled,
    claudeCodePermission: r.claudeCodePermission === "read" || r.claudeCodePermission === "edit" || r.claudeCodePermission === "full" ? r.claudeCodePermission : d.claudeCodePermission,
    claudeCodeNetwork: typeof r.claudeCodeNetwork === "boolean" ? r.claudeCodeNetwork : d.claudeCodeNetwork,
    claudeCodeMaxMinutes: Math.min(positiveInt(r.claudeCodeMaxMinutes, d.claudeCodeMaxMinutes), 120),
    claudeCodeWorkdir: text(r.claudeCodeWorkdir, d.claudeCodeWorkdir),
    claudeCodeModel: text(r.claudeCodeModel, d.claudeCodeModel),
    voiceEnabled: typeof r.voiceEnabled === "boolean" ? r.voiceEnabled : d.voiceEnabled,
    telegramVoice: typeof r.telegramVoice === "boolean" ? r.telegramVoice : d.telegramVoice,
    telegramEnabled: typeof r.telegramEnabled === "boolean" ? r.telegramEnabled : d.telegramEnabled,
    voiceUrl: httpUrl(r.voiceUrl, d.voiceUrl),
    voiceName: nonEmptyText(r.voiceName, d.voiceName),
  };
}
