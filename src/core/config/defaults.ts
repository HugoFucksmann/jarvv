/**
 * JARVIS Core — Valores por defecto de la configuración. Son la base de `normalize`: un campo ausente o inválido en `jarvis-config.json` toma el de aquí.
 */

import { DEFAULT_MODEL_PAUSE_MAX_MS, TIMEOUT_DEFAULTS } from "../timeouts.ts";
import type { JarvisConfig } from "./schema.ts";

export const DEFAULT_CONFIG: JarvisConfig = {
  qwenUrl: "http://127.0.0.1:11434",
  qwenModel: "qwen3.5:4b",
  thinking: false,
  qwenNumCtx: 16384,
  qwenMaxTokens: { arguments: 2048, final: 2048 },
  modelKeepAlive: "30m",
  qwenTimeoutMs: TIMEOUT_DEFAULTS.qwenMs,
  qwenThinkingTimeoutMs: TIMEOUT_DEFAULTS.qwenThinkingMs,
  decisionUrl: "http://127.0.0.1:11434",
  decisionModel: "d3:2b",
  decisionMaxContext: 16384,
  decisionTimeoutMs: TIMEOUT_DEFAULTS.decisionMs,
  modelUnavailablePauseMaxMs: DEFAULT_MODEL_PAUSE_MAX_MS,
  allowedDirectories: [],
  freeSearchMcp: {
    // `mcp/free-search/constraints.txt` fija las ~90 dependencias transitivas (las genera `uv pip compile` desde `requirements.in`); sin él `uvx`
    // las resuelve por rangos y dos arranques en fechas distintas podrían traer versiones distintas. La ruta es relativa a la raíz del proyecto.
    command: "uvx",
    args: ["--from", "free-search-mcp==0.18.0", "--with", "selectolax==0.3.34", "--constraints", "mcp/free-search/constraints.txt", "free-search-mcp"],
    // Sin el carril de agentes: con una sesión de Codex firmada en la PC, `auto` mandaría las búsquedas también a ChatGPT y gastaría su cuota.
    env: { SEARCH_MCP_AGENT_ENGINES: "off" },
  },
  providerTimeoutMs: TIMEOUT_DEFAULTS.providerMs,
  toolTimeoutsMs: {},
  modelTimeoutsMs: {},
  runCommandDefaultWaitSec: TIMEOUT_DEFAULTS.runCommandDefaultWaitSec,
  runCommandMaxWaitSec: TIMEOUT_DEFAULTS.runCommandMaxWaitSec,
  webJudgeTimeoutMs: TIMEOUT_DEFAULTS.webJudgeMs,
  sseKeepAliveMs: TIMEOUT_DEFAULTS.sseKeepAliveMs,
  shutdownDrainMs: TIMEOUT_DEFAULTS.shutdownDrainMs,
  traceEnabled: true,
  traceDir: "jarvis-traces",
  refsDir: "data/refs",
  retentionDays: 10,
  logRetentionDays: 30,
  retentionMaxMb: 250,
  blacklist: [],
  autoMode: false,
  closeByListCoverage: true,
  webSearchUseJudge: true,
  claudeCodeEnabled: false,
  claudeCodePermission: "edit",
  claudeCodeNetwork: false,
  claudeCodeMaxMinutes: 20,
  claudeCodeWorkdir: "",
  claudeCodeModel: "",
  voiceEnabled: false,
  telegramVoice: false,
  telegramEnabled: true,
  voiceUrl: "http://127.0.0.1:8880",
  voiceName: "default",
};
