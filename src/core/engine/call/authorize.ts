/**
 * JARVIS Core — Autorización de una llamada (`runCall`, fases 6 a 6c y la decisión de si pide confirmación al usuario).
 *
 * Con la llamada ya preparada (argumentos y huella), decide si puede seguir y qué exige antes de ejecutarla. El orden de los cortes es este y no cambia:
 *
 *   Guard (`DENY`) → lista negra `blocked` → pre-chequeo determinista → `allowedDirectories` → ¿pide confirmación al usuario?
 *
 * Tiene tres piezas, de la más pura a la que toca el disco:
 * - `evaluatePolicy` (síncrona, sin disco de la tarea ni modelos): Guard, modo automático, nivel de la operación y lista negra. Se prueba con una tabla.
 * - `needsConfirmation` (pura): dada la política y lo que dejó el pre-chequeo, ¿se le pide al usuario? Es la regla central de `autoMode` y los niveles.
 * - `checkCallArgs` (asíncrona; analiza el comando y mira el disco): pre-chequeo y `allowedDirectories`.
 * `authorize` las compone. No registra nada: devuelve un rechazo (que `runCall` registra) o la decisión con la que siguen la confirmación y la revisión.
 */

import type { CallStatus } from "../../ctx/index.ts";
import type { EngineDeps } from "../../contracts.ts";
import type { UserEnvironment } from "../../environment.ts";
import { checkAllowedDirectory } from "../../policy/allowedDirs.ts";
import { blacklistMatch } from "../../policy/blacklist.ts";
import type { Blacklist, ListHit } from "../../policy/blacklist.ts";
import { Guard } from "../../policy/guard.ts";
import { pathValuesOf } from "../../policy/pathArgs.ts";
import { approvalTierOf, journaledTier } from "../../policy/tiers.ts";
import { isKnownTool } from "../../tools/manifest.ts";
import type { ApprovalTier } from "../../types/policy.ts";
import type { PreparedCall } from "./record.ts";
import type { EngineEnv } from "../shared/env.ts";
import { analyzePowerShell } from "./precheck/powershell.ts";
import { collectSources } from "./precheck/sources.ts";
import { precheckCall } from "./precheck/rules.ts";
import { deliverWriteProblem } from "./deliver.ts";
import { REAL_DISK } from "./postcondition.ts";
import type { CommandReport, PrecheckSources, Segment } from "./precheck/types.ts";
import { unnamedTargetSummary } from "../../tools/missingArg.ts";
import { assessTaint, insideFolder, unnamedWriteTarget, NO_TAINT, outputTaintOf } from "./taint.ts";
import { accepts } from "../../decisionPoints.ts";
import { pauseOf, queryModel } from "../shared/failures.ts";
import type { TaintVerdict } from "./taint.ts";
import type { OutputTaint, PlanItem } from "../../ctx/index.ts";
import { planUndo } from "../../journal/plan.ts";
import type { UndoPlan } from "../../journal/types.ts";
import { inputAnswersProcess } from "../shared/ask.ts";

type GuardVerdict = ReturnType<typeof Guard.evaluate>;

/** Lo que ve el modelo cuando el Guard deniega una llamada: que no se ejecutó, el motivo de la regla y que siga por otro camino. */
export function policyDenialNote(reason: string | undefined): string {
  return `Denied by the security policy; it was not performed. ${reason ?? ""} Do not try this operation again: take a different approach, or leave this part out.`.replace(/\s+/g, " ").trim();
}

/** La lista negra vigente: estática o leída en vivo de la configuración. */
export const currentBlacklist = (deps: EngineDeps): Blacklist => (typeof deps.blacklist === "function" ? deps.blacklist() : deps.blacklist);

/** La llamada no puede seguir: `runCall` la registra con este `status` y este resumen (que se recorta al registrarlo). */
export interface Rejection {
  readonly kind: "reject";
  readonly status: CallStatus;
  readonly summary: string | null;
}

const reject = (status: CallStatus, summary: string | null = null): Rejection => ({ kind: "reject", status, summary });

// ───────────────────────── Política: Guard, modo, nivel y lista negra ─────────────────────────

/** Lo que dejan Guard, el modo automático, el nivel y la lista negra, sin haber rechazado la llamada. */
export interface PolicyFacts {
  readonly guard: GuardVerdict;
  readonly auto: boolean;
  /** Nivel de la operación; `null` si no es una escritura. */
  readonly tier: ApprovalTier | null;
  /** Coincidencia con la lista negra (reglas de comando integradas o configuración), o `null`. */
  readonly listed: ListHit | null;
}

/** El resultado de `evaluatePolicy` cuando no rechaza. */
type PolicyVerdict = PolicyFacts & { readonly kind: "ok" };

/**
 * Política (fases 6 y 6a). `DENY` de Guard (comando catastrófico, regla B de las carpetas protegidas): no se ejecuta y queda `tool_rejected` con la razón, como un
 * rechazo de la lista negra; la tarea NO cierra (`maxDeniedPerStep` corta el paso si el modelo insiste). Lista negra nivel `blocked`: se rechaza acá con la razón
 * escrita, siempre. Nivel `sensitive`: lo confirma el usuario (con modo automático también), y si lo aprueba D3 no entra. El nivel por aprobación (`tier`) clasifica las escrituras en verde, amarillo y rojo (`policy/tiers.ts`).
 */
function evaluatePolicy(call: PreparedCall, environment: UserEnvironment, deps: EngineDeps): PolicyVerdict | Rejection {
  const { provider, resolved, kind, policy } = call;
  const toolName = call.tool.name;

  const guard = Guard.evaluate(provider, toolName, resolved, deps.guardScope);
  if (guard.decision === "DENY") return reject("tool_rejected", policyDenialNote(guard.reason));

  const auto = deps.autoMode();
  const tier: ApprovalTier | null = kind === "write" ? (isKnownTool(provider, toolName) ? approvalTierOf(toolName, resolved, environment) : "red") : null;
  const listed = blacklistMatch(currentBlacklist(deps), provider, toolName, policy.mutates, resolved, deps.guardScope.homeDirs);
  if (listed !== null && listed.level === "blocked") return reject("tool_rejected", listed.reason);

  return { kind: "ok", guard, auto, tier, listed };
}

// ───────────────────────── ¿Se le pide confirmación al usuario? ─────────────────────────

interface ConfirmationInput {
  readonly verdict: PolicyFacts;
  /** El taint exige confirmar la salida a internet (dato privado o tríada): como lo obligatorio de Guard, también con modo automático. */
  readonly taintMandatory?: boolean;
  /** `allowedDirectories` no pudo resolver una ruta (con la razón), o `null`. */
  readonly allowedUnresolvableReason: string | null;
  /** La respuesta del usuario a un proceso, enviada tal cual a ese proceso. */
  readonly userAuthored: boolean;
}

/**
 * ¿La llamada pide confirmación al usuario? La piden siempre (con o sin modo automático) lo obligatorio de Guard (rutas sensibles), lo rojo, toda coincidencia de la
 * lista negra y una ruta no resoluble en `allowedDirectories`. El amarillo la pide solo sin modo automático (con él lo valida D3); lo verde no. Lo que el usuario ya
 * escribió (`userAuthored`) no se le vuelve a pedir, salvo una ruta no resoluble.
 */
export function needsConfirmation({ verdict, allowedUnresolvableReason, userAuthored, taintMandatory = false }: ConfirmationInput): boolean {
  const { guard, auto, tier, listed } = verdict;
  if (allowedUnresolvableReason !== null) return true;
  if (userAuthored) return false;
  return guard.mandatory === true || taintMandatory || tier === "red" || (tier === "yellow" && !auto) || listed !== null;
}

// ───────────────────────── Pre-chequeo y allowedDirectories ─────────────────────────

/** Rutas de los argumentos que `allowedDirectories` debe revisar. */
function toolPathArgs(args: Readonly<Record<string, unknown>>): string[] {
  return pathValuesOf(args);
}

type ArgsCheck = Rejection | { readonly kind: "cancelled" } | { readonly kind: "ok"; readonly allowedUnresolvableReason: string | null };

/**
 * Fases 6b y 6c. Pre-chequeo determinista (sin modelo): lo comprobable se rechaza con una razón escrita que llega al LLM de argumentos. Después, `allowedDirectories`
 * en vivo para todas las herramientas, incluido `run_command` (cwd + rutas del AST de PowerShell): lo fuera de alcance se rechaza; lo que no se puede resolver
 * obliga a pedir confirmación al usuario (`allowedUnresolvableReason`).
 */
async function checkCallArgs(env: EngineEnv, call: PreparedCall, environment: UserEnvironment, sources: PrecheckSources): Promise<ArgsCheck> {
  const { ctx, runtime, deps } = env;
  const { kind, resolved } = call;
  const toolName = call.tool.name;

  // Analizador AST por llamada (lo comparten precheckCall y el chequeo de rutas de run_command en allowedDirectories).
  const rawAnalyzer = deps.analyzeCommand ?? analyzePowerShell;
  let cachedCmdReport: Promise<CommandReport | null> | null = null;
  let cachedCmdText: string | null = null;
  const analyzeCmd = (cmd: string): Promise<CommandReport | null> => {
    if (cachedCmdReport === null || cachedCmdText !== cmd) {
      cachedCmdText = cmd;
      cachedCmdReport = rawAnalyzer(cmd);
    }
    return cachedCmdReport;
  };

  // 6b. Pre-chequeo determinista.
  const finding = await precheckCall({ tool: toolName, kind, args: resolved, sources, environment }, analyzeCmd);
  if (runtime.cancelled || ctx.isClosed()) return { kind: "cancelled" };
  if (finding !== null) return reject(finding.review, finding.reason);
  // Un ítem de entrega escribe solo lo averiguado (`deliver.ts`).
  const invented = kind === "write" ? deliverWriteProblem(ctx, call.stepId, resolved, deps.disk ?? REAL_DISK) : null;
  if (invented !== null) return reject("args_invalid", invented);
  // 6c. allowedDirectories.
  const allowedDirs = (deps.allowedDirectories?.() ?? []).map((d) => d.trim()).filter(Boolean);
  let allowedUnresolvableReason: string | null = null;
  if (allowedDirs.length > 0) {
    const effectiveCwd = typeof resolved.cwd === "string" && resolved.cwd.trim() !== "" ? resolved.cwd.trim() : environment.home;
    const pathArgs = toolPathArgs(resolved);
    for (const p of pathArgs) {
      const res = checkAllowedDirectory(p, allowedDirs, {
        home: environment.home,
        ...(toolName === "run_command" ? { cwdBase: effectiveCwd } : {}),
      });
      if (!res.allowed) {
        if (res.reason === "outside") {
          return reject("tool_rejected", policyDenialNote(`La ruta '${p}' está fuera de allowedDirectories.`));
        }
        allowedUnresolvableReason ??= `La ruta '${p}' no se pudo resolver contra allowedDirectories.`;
      }
    }
    if (toolName === "run_command" && typeof resolved.command === "string") {
      const cwdCheck = checkAllowedDirectory(effectiveCwd, allowedDirs, { home: environment.home });
      if (!cwdCheck.allowed) {
        if (cwdCheck.reason === "outside") {
          return reject("tool_rejected", policyDenialNote(`La carpeta de trabajo '${effectiveCwd}' está fuera de allowedDirectories.`));
        }
        allowedUnresolvableReason ??= `La carpeta de trabajo '${effectiveCwd}' no se pudo resolver contra allowedDirectories.`;
      }
      const cmdReport = environment.platform === "windows" || deps.analyzeCommand !== undefined ? await analyzeCmd(resolved.command) : null;
      if (runtime.cancelled || ctx.isClosed()) return { kind: "cancelled" };
      if (cmdReport === null) {
        allowedUnresolvableReason ??= "No se pudieron analizar todas las rutas del comando contra allowedDirectories.";
      } else {
        for (const dp of cmdReport.detectedPaths ?? []) {
          const dpCheck = checkAllowedDirectory(dp, allowedDirs, { cwdBase: effectiveCwd, home: environment.home });
          if (!dpCheck.allowed) {
            if (dpCheck.reason === "outside") {
              return reject("tool_rejected", policyDenialNote(`La ruta '${dp}' detectada en el comando está fuera de allowedDirectories.`));
            }
            allowedUnresolvableReason ??= `La ruta '${dp}' detectada en el comando no se pudo resolver contra allowedDirectories.`;
          }
        }
        const unresolvable = cmdReport.unresolvablePaths?.[0];
        if (unresolvable !== undefined) {
          allowedUnresolvableReason ??= `El comando usa rutas o variables sin resolver (${unresolvable}) que no pueden verificarse contra allowedDirectories.`;
        }
      }
    }
  }
  return { kind: "ok", allowedUnresolvableReason };
}

// ───────────────────────── Composición ─────────────────────────

/** Con lo que `authorize` deja a la confirmación y a la revisión: lo que cada una necesita, empaquetado. */
export interface Authorization extends PolicyFacts {
  readonly kind: "proceed";
  readonly allowedUnresolvableReason: string | null;
  /** La respuesta del usuario a un proceso, enviada tal cual: ni confirmación ni D3. */
  readonly userAuthored: boolean;
  /** ¿Se le pide confirmación al usuario antes de ejecutar? Si la aprobó, D3 no entra. */
  readonly askUser: boolean;
  /** Taint de los argumentos (doc 08): proveniencia, subida a rojo y confirmación obligatoria de salida. */
  readonly taint: TaintVerdict;
  /** De dónde viene lo que va a devolver la llamada (se registra con ella). */
  readonly output: OutputTaint;
  /**
   * La inversa planeada (diario, doc 07 §4.1), sin copiar nada todavía; `null` sin diario o si la llamada no cambia nada que se deshaga. En esta fase no cambia el
   * nivel: la baja por reversibilidad es de F3c, y el taint tiene precedencia sobre ella.
   */
  readonly undo: UndoPlan | null;
}

type AuthorizeResult = Rejection | { readonly kind: "cancelled" } | Authorization;

/**
 * La carpeta del usuario que contiene el destino y si las subcarpetas de en medio aparecen tal cual en el pedido («la carpeta jarvis-live del escritorio»). `null` si no
 * está en una (Escritorio, Documentos, Descargas; el Inicio no: todo está ahí) o si una subcarpeta no aparece: entonces nadie la nombró y no hay nada que preguntarle al modelo.
 * Nombrar las subcarpetas es copiarlas, sin idioma de por medio; nombrar la carpeta del usuario («el escritorio», «on my desktop») es lenguaje, y eso lo decide el modelo.
 */
function userFolderOf(place: string, request: string, env: UserEnvironment): string | null {
  const roots: [string | undefined, string][] = [
    [env.desktop, "Desktop"],
    [env.documents, "Documents"],
    [env.downloads, "Downloads"],
  ];
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const said = request.toLowerCase();
  for (const [root, name] of roots) {
    if (root === undefined || root === "" || !insideFolder(place, root)) continue;
    const below = norm(place).slice(norm(root).length).split("/").filter((p) => p !== "");
    // La última parte es el archivo o la carpeta que se crea: su nombre lo puede elegir la tarea, como en la carpeta del usuario misma.
    const folders = below.slice(0, -1);
    return folders.every((f) => said.includes(f)) ? name : null;
  }
  return null;
}

/**
 * El destino sin nombrar de una escritura, o `null`. Primero la procedencia (`unnamedWriteTarget`, sin modelo); si ella no lo encuentra en ninguna fuente pero está en una
 * carpeta del usuario cuyas subcarpetas nombra el pedido (`userFolderOf`), el modelo de decisión dice si el pedido pone ahí el resultado (`place_named`). Sin esa consulta, o si falla, queda sin nombrar: se le pregunta al usuario, que es el
 * lado barato.
 */
async function unnamedPlace(env: EngineEnv, call: PreparedCall, environment: UserEnvironment, segments: readonly Segment[]): Promise<string | null | "cancelled"> {
  const { ctx } = env;
  const where = ctx.find("steps", {}).find((s) => s.id === call.stepId);
  const owner = where?.itemId ? ((ctx.get(where.itemId) as PlanItem | undefined) ?? null) : null;
  const unnamed = unnamedWriteTarget({ ctx, provider: call.provider, tool: call.tool.name, kind: call.kind, args: call.resolved, segments, item: owner, env: environment, raw: call.recorded });
  const ask = env.decision.placeNamed;
  const folder = unnamed === null ? null : userFolderOf(unnamed, ctx.task.request, environment);
  if (unnamed === null || folder === null || ask === undefined) return unnamed;
  const query = await queryModel(() => ask.call(env.decision, { request: ctx.task.request, folder }, env.runtime.signal), pauseOf(env, "decision"));
  if (env.runtime.cancelled || ctx.isClosed()) return "cancelled";
  return query.ok && accepts("place_named", query.value.named) ? null : unnamed;
}

/** Fases 6 a 6c y la decisión de confirmar. No registra nada ni pide nada al usuario: eso es de `runCall`. */
export async function authorize(env: EngineEnv, call: PreparedCall, environment: UserEnvironment): Promise<AuthorizeResult> {
  const { ctx, deps } = env;

  const evaluated = evaluatePolicy(call, environment, deps);
  if (evaluated.kind === "reject") return evaluated;
  const { kind: _ok, ...verdict } = evaluated;

  const sources = collectSources(ctx);
  const checked = await checkCallArgs(env, call, environment, sources);
  if (checked.kind !== "ok") return checked;
  const { allowedUnresolvableReason } = checked;

  // Un destino que nadie nombró (`taint.ts`): se le pregunta al usuario dónde, una vez. Si ya contestó algo en la tarea y el destino sigue sin nombrar, la escritura
  // sube a rojo (confirmación con la ruta a la vista); lo mismo con lo que Guard ya obliga a confirmar. Corrida real 2026-12-17: «guardá el texto en un archivo»
  // escribió en la carpeta de otra tarea sin preguntar.
  const unnamed = call.kind === "write" ? await unnamedPlace(env, call, environment, sources.segments ?? []) : null;
  if (unnamed === "cancelled") return { kind: "cancelled" };
  if (unnamed !== null && verdict.guard.mandatory !== true && !ctx.find("steps", {}).some((s) => ctx.answers(s.id).length > 0)) {
    return reject("info_missing", unnamedTargetSummary(unnamed));
  }

  // La respuesta del usuario a un proceso, enviada tal cual a ese proceso, ya la escribió él: no se le pide aprobarla ni la revisa D3. No vale con una
  // ruta sensible ni con una coincidencia de la lista negra, que siguen su camino.
  const userAuthored =
    verdict.guard.mandatory !== true &&
    verdict.listed === null &&
    allowedUnresolvableReason === null &&
    inputAnswersProcess(ctx, call.stepId, call.tool.name, call.resolved, call.recorded.input);
  // Taint (doc 08): lo que el usuario escribió no se marca. Un valor solo externo en un destino peligroso sube la escritura a rojo; un dato privado que sale a internet,
  // o la tríada, exige confirmar también con modo automático.
  const step = ctx.find("steps", {}).find((s) => s.id === call.stepId);
  const item = step?.itemId ? ((ctx.get(step.itemId) as PlanItem | undefined) ?? null) : null;
  const taint = userAuthored ? NO_TAINT : assessTaint({ ctx, provider: call.provider, tool: call.tool.name, kind: call.kind, args: call.resolved, segments: sources.segments ?? [], item, env: environment, raw: call.recorded, unnamed });
  const undo = env.deps.journal !== undefined && call.kind === "write" ? planUndo(call.tool.name, call.resolved) : null;
  // Con el diario cubriéndola por completo, pisar o borrar algo del usuario deja de ser rojo (doc 07 §6); el taint sube a rojo después y eso no baja.
  const journaled = verdict.tier === null ? null : journaledTier(call.tool.name, verdict.tier, undo, environment);
  const tier = journaled !== null && taint.raise !== null ? "red" : journaled;
  const raised = { ...verdict, tier };
  const askUser = needsConfirmation({ verdict: raised, allowedUnresolvableReason, userAuthored, taintMandatory: taint.egress !== null });
  const output = outputTaintOf(call.provider, call.tool.name, call.resolved, environment, env.deps.zoneMarked);

  return { kind: "proceed", ...raised, allowedUnresolvableReason, userAuthored, askUser, taint, output, undo };
}
