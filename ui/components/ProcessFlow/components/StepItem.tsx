import type React from "react";
import { memo, useState } from "react";
import { ChevronDown, ChevronRight, Terminal, FileText, Clock, ShieldCheck, ShieldAlert, ListTree, Timer, AlertCircle, Cpu } from "lucide-react";
import type { CallDto, ErrorDto, StepDto, TaskState } from "../../../types/api.ts";
import { STEP_STATE_LABELS, formatVerdictReason } from "../../../utils/taskStatus.ts";
import { getRouteLabel } from "../../../utils/routeLabels.ts";
import { formatDuration } from "../../../utils/timeFormat.ts";
import { CopyButton } from "../../Shared/CopyButton.tsx";
import { JsonText, JsonView, tryParseJson } from "../../Shared/JsonView.tsx";
import { StepStatusIcon } from "../../Shared/StepStatusIcon.tsx";

interface StepItemProps {
  step: StepDto;
  calls: CallDto[];
  errors?: ErrorDto[];
  processPids?: string[];
  index: number;
  isCurrent: boolean;
  isLast?: boolean;
  onViewRef?: (refId: string) => void;
  /** Abre el inspector de consultas a modelos de esa llamada (solo con la tarea terminada). */
  onViewQueries?: (callId: string) => void;
  allCalls?: CallDto[];
  taskState?: TaskState;
}

function callStatusTone(status?: string): string {
  if (status === "ok") return "text-emerald-400";
  if (status === "no_data" || status === "not_found" || status === "waiting_input") return "text-yellow-400";
  return status ? "text-rose-400" : "text-slate-400";
}

function callVerdictLabel(call: CallDto): string {
  if (call.verdict === "approved") return "VERIFICADO (Aprobado)";
  if (call.verdict === "rejected") return "RECHAZADO";
  switch (call.status) {
    case "ok":
      return "OK";
    case "no_data":
      return "SIN DATOS";
    case "not_found":
      return "NO ENCONTRADO";
    case "tool_error":
      return "ERROR DE HERRAMIENTA";
    case "exception":
      return "EXCEPCIÓN";
    case "interrupted":
      return "INTERRUMPIDO";
    case "waiting_input":
      return "ESPERANDO RESPUESTA";
    case "denied":
      return "DENEGADO";
    case "args_invalid":
      return "ARGUMENTOS INVÁLIDOS";
    case "loop_blocked":
      return "BLOQUEADO (BUCLE)";
    case "user_rejected":
      return "RECHAZADO POR USUARIO";
    case "tool_rejected":
      return "RECHAZADO POR POLÍTICA";
    case "info_missing":
      return "FALTA INFORMACIÓN";
    default:
      return call.status ? call.status.toUpperCase() : "EJECUTADO";
  }
}

const OutputViewer: React.FC<{ text: string; copyTitle: string; className?: string }> = ({
  text,
  copyTitle,
  className = "",
}) => {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className={`flex flex-col gap-1 ${className}`}>
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-1 text-[11px] text-accent-400 hover:text-accent-300 cursor-pointer"
        >
          {expanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
          <span>Salida completa ({text.length} caracteres)</span>
        </button>
        <CopyButton
          text={text}
          title={copyTitle}
          iconSize="w-2.5 h-2.5"
          className="gap-1 text-[11px] text-slate-400 hover:text-white px-1.5 py-0.5 rounded hover:bg-slate-800"
        />
      </div>
      {expanded && (
        <div className="p-2.5 bg-slate-950 border border-slate-800 rounded-lg max-h-60 overflow-y-auto">
          <JsonText text={text} defaultDepth={2} />
        </div>
      )}
    </div>
  );
};

const StepItemBase: React.FC<StepItemProps> = ({
  step,
  calls,
  errors = [],
  processPids = [],
  index,
  isCurrent,
  isLast = false,
  onViewRef,
  onViewQueries,
  allCalls: _allCalls,
  taskState: _taskState,
}) => {
  const [showCalls, setShowCalls] = useState(false);
  const callsCount = calls.length;
  const rejectedCallsWithReason = calls.filter((c) => Boolean(c.reason));

  const displayInstruction = step.instruction;

  const effectiveRoute = calls[0]?.route ?? null;

  return (
    <div
      className={`relative flex flex-col gap-2 py-3 px-3.5 rounded-xl transition-colors ${isCurrent
          ? "bg-slate-900 ring-1 ring-inset ring-accent-500/20"
          : "hover:bg-slate-900/40"
        }`}
    >
      {!isLast && (
        <span
          aria-hidden="true"
          className="absolute left-[1.45rem] top-9 -bottom-2 w-px bg-slate-800"
        />
      )}

      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="mt-0.5">
            <StepStatusIcon state={step.state} />
          </div>
          <div className="flex flex-col gap-0.5 min-w-0">
            <div className="flex items-center gap-2 text-xs flex-wrap">
              <span className="font-mono text-slate-500 tabular-nums">#{index + 1}</span>
              {effectiveRoute && (
                <span className="text-slate-400 font-medium">
                  {getRouteLabel(effectiveRoute)}
                </span>
              )}
              {step.at && (
                <span className="text-[11px] text-slate-500 flex items-center gap-1 tabular-nums">
                  <Clock className="w-2.5 h-2.5" />
                  <span>{new Date(step.at).toLocaleTimeString()}</span>
                </span>
              )}
            </div>

            <p className="text-sm text-slate-100">{displayInstruction}</p>

            {errors.length > 0 && (
              <div className="flex flex-col gap-1 mt-1">
                {errors.map((err, eIdx) => (
                  <div
                    key={err.id || eIdx}
                    className="flex items-center gap-1.5 text-xs text-rose-300"
                  >
                    <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    <span>
                      Servicio no disponible (<span className="font-mono">{err.kind}</span>)
                    </span>
                    <span className="text-slate-500 tabular-nums">
                      · {new Date(err.at).toLocaleTimeString()}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {processPids.length > 0 && (
              <div className="flex items-center gap-1.5 text-xs text-accent-300 mt-1 tabular-nums">
                <Cpu className="w-3.5 h-3.5 text-accent-400 shrink-0" />
                <span>
                  Proceso en segundo plano · {processPids.length === 1 ? "PID" : "PIDs"}:{" "}
                  <span className="font-mono text-slate-200">{processPids.join(", ")}</span>
                </span>
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 text-xs shrink-0">
          <span className="text-slate-400">{STEP_STATE_LABELS[step.state] || step.state}</span>
        </div>
      </div>

      {/* Historial de llamadas a herramientas asociadas a este paso */}
      {callsCount > 0 && (
        <div className="ml-7 mt-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <button
              type="button"
              onClick={() => setShowCalls((v) => !v)}
              className="flex items-center gap-1.5 text-xs text-accent-400 hover:text-accent-300 transition-colors cursor-pointer"
            >
              {showCalls ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
              <span>
                {callsCount} llamada{callsCount > 1 ? "s" : ""} a herramientas
              </span>
            </button>

            {!showCalls && rejectedCallsWithReason.length > 0 && (
              <span className="flex items-center gap-1 text-[11px] text-yellow-300/90">
                <ShieldAlert className="w-3 h-3 text-yellow-400 shrink-0" />
                <span>
                  {rejectedCallsWithReason.length === 1
                    ? `${rejectedCallsWithReason[0].tool}: ${formatVerdictReason(rejectedCallsWithReason[0].reason!)}`
                    : `${rejectedCallsWithReason.length} rechazos: ${rejectedCallsWithReason.map((c) => `${c.tool} (${c.reason})`).join(" · ")}`}
                </span>
              </span>
            )}
          </div>

          {showCalls && (
            <div className="mt-2 flex flex-col divide-y divide-slate-800/60 border-l border-slate-800 pl-3">
              {calls.map((c, cIdx) => {
                const tone = callStatusTone(c.status);
                const verdict = callVerdictLabel(c);

                const currentCallAtMs = typeof c.at === "number" ? c.at : Date.parse(c.at) || 0;
                const prevTimestampMs =
                  cIdx > 0
                    ? typeof calls[cIdx - 1].at === "number"
                      ? (calls[cIdx - 1].at as number)
                      : Date.parse(String(calls[cIdx - 1].at)) || 0
                    : step.at
                      ? typeof step.at === "number"
                        ? step.at
                        : Date.parse(step.at) || 0
                      : 0;
                const durationMs =
                  currentCallAtMs > 0 && prevTimestampMs > 0 && currentCallAtMs >= prevTimestampMs
                    ? currentCallAtMs - prevTimestampMs
                    : null;

                return (
                  <div key={`call-${c.id || cIdx}`} className="py-2.5 text-xs">
                    <div className="flex items-center justify-between text-slate-400 mb-1 flex-wrap gap-1.5">
                      <div className="flex items-center gap-1.5 text-slate-100 font-semibold flex-wrap">
                        <Terminal className="w-3 h-3 text-accent-400" />
                        <span className="font-mono">{c.tool}</span>
                        <span
                          className={`text-[11px] font-mono font-normal px-1.5 py-0.5 rounded ${c.kind === "write"
                              ? "bg-yellow-950/40 text-yellow-300 border border-yellow-800/50"
                              : "bg-slate-800 text-slate-300"
                            }`}
                        >
                          {c.kind}
                        </span>
                        {c.taint?.integrity === "external" && (
                          <span
                            className="text-[11px] font-normal px-1.5 py-0.5 rounded bg-slate-800 text-amber-300 border border-amber-800/50"
                            title={`Lo que devolvió viene de afuera (${c.taint.from}): se trata como dato, no como instrucción.`}
                          >
                            contenido externo
                          </span>
                        )}
                        {c.argTaint && c.argTaint.external.length > 0 && (
                          <span
                            className="text-[11px] font-normal px-1.5 py-0.5 rounded bg-amber-950/40 text-amber-300 border border-amber-800/50"
                            title={`Usa texto que salió solo de ${c.argTaint.external.map((v) => v.origins.join(", ")).join("; ")}: ${c.argTaint.external.map((v) => v.value).join(" · ")}`}
                          >
                            argumentos de origen externo
                          </span>
                        )}
                        {c.argTaint && c.argTaint.private.length > 0 && (
                          <span
                            className="text-[11px] font-normal px-1.5 py-0.5 rounded bg-rose-950/40 text-rose-300 border border-rose-800/50"
                            title={`Envía a internet datos leídos de esta PC: ${c.argTaint.private.map((v) => v.value).join(" · ")}`}
                          >
                            dato privado hacia internet
                          </span>
                        )}
                        {c.ref && (
                          <button
                            type="button"
                            onClick={() => onViewRef?.(c.ref!)}
                            className="flex items-center gap-1 text-[11px] font-normal px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors cursor-pointer"
                            title={`Ver contenido completo de referencia ${c.ref}`}
                          >
                            <FileText className="w-2.5 h-2.5 text-accent-400" />
                            <span className="font-mono">{c.ref}</span>
                            <span className="text-[10px] underline text-slate-400">ver</span>
                          </button>
                        )}
                        {onViewQueries && (
                          <button
                            type="button"
                            onClick={() => onViewQueries(c.id)}
                            className="flex items-center gap-1 text-[11px] font-normal px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors cursor-pointer"
                            title="Ver entradas y salidas de los modelos de esta llamada"
                          >
                            <ListTree className="w-2.5 h-2.5 text-accent-400" />
                            <span>modelos</span>
                          </button>
                        )}
                        {c.at && (
                          <span className="text-[11px] text-slate-500 font-normal tabular-nums">
                            {new Date(c.at).toLocaleTimeString()}
                          </span>
                        )}
                        {durationMs !== null && durationMs >= 0 && (
                          <span
                            className="flex items-center gap-0.5 text-[11px] text-slate-400 font-mono font-normal tabular-nums bg-slate-800/80 px-1 py-0.5 rounded border border-slate-700/60"
                            title={`Intervalo aproximado hasta completar esta llamada: ${formatDuration(durationMs)}`}
                          >
                            <Timer className="w-2.5 h-2.5 text-slate-400" />
                            <span>{formatDuration(durationMs)}</span>
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        {c.verdict === "approved" && (
                          <span className="flex items-center gap-0.5 text-[11px] text-emerald-400 font-semibold bg-emerald-950/40 px-1.5 py-0.5 rounded border border-emerald-800/50">
                            <ShieldCheck className="w-2.5 h-2.5" />
                            <span>D4 Verificado</span>
                          </span>
                        )}
                        {c.verdict === "rejected" && (
                          <span className="flex items-center gap-0.5 text-[11px] text-rose-400 font-semibold bg-rose-950/40 px-1.5 py-0.5 rounded border border-rose-800/50">
                            <ShieldAlert className="w-2.5 h-2.5" />
                            <span>D4 Rechazado</span>
                          </span>
                        )}
                        <span className={`text-[11px] font-bold ${tone}`} title={c.status}>
                          {verdict}
                        </span>
                      </div>
                    </div>

                    {c.reason && (
                      <div className="flex items-center gap-1.5 text-xs text-yellow-300 bg-yellow-950/25 border border-yellow-800/40 rounded px-2 py-1 mb-1.5">
                        <ShieldAlert className="w-3.5 h-3.5 text-yellow-400 shrink-0" />
                        <span>
                          Motivo de rechazo: <span className="font-medium">{formatVerdictReason(c.reason)}</span>
                        </span>
                      </div>
                    )}

                    {c.args && Object.keys(c.args).length > 0 && (
                      <div className="my-1.5 p-2.5 bg-slate-950 border border-slate-800 rounded-lg">
                        <div className="text-[11px] font-medium text-slate-500 mb-1">Argumentos</div>
                        <JsonView value={c.args} defaultDepth={1} toolbar={false} />
                      </div>
                    )}

                    {c.sig && (
                      <div className="text-[11px] text-slate-500 font-mono truncate mb-1">
                        <span className="text-slate-600">sig: </span>
                        {c.sig}
                      </div>
                    )}

                    {c.summary && (() => {
                      const isJson = /^\s*[{\[]/.test(c.summary) && tryParseJson(c.summary).ok;
                      const isLong = c.summary.length > 220 || c.summary.split("\n").length > 3;
                      if (!isLong && !isJson) {
                        return (
                          <div className="flex items-start justify-between gap-2 mt-1">
                            <p className="text-[13px] text-slate-300 whitespace-pre-wrap break-words flex-1 min-w-0">
                              {c.summary}
                            </p>
                            <CopyButton
                              text={c.summary}
                              title="Copiar salida de herramienta"
                              iconSize="w-3 h-3"
                              className="shrink-0 text-slate-500 hover:text-white p-1 rounded hover:bg-slate-800"
                            />
                          </div>
                        );
                      }
                      return (
                        <div className="mt-1 flex flex-col gap-1">
                          {!isJson && (
                            <p className="text-[13px] text-slate-300 line-clamp-3">
                              {c.summary}
                            </p>
                          )}
                          <OutputViewer
                            text={c.summary}
                            copyTitle="Copiar salida de herramienta"
                          />
                        </div>
                      );
                    })()}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const StepItem = memo(StepItemBase);