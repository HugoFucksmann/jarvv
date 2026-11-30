import React, { useState } from "react";
import { Loader2, CheckCircle2, AlertTriangle, XCircle, Laptop, ShieldCheck, Shield } from "lucide-react";
import { StatusDot, type StatusDotStatus } from "../../Shared/StatusDot.tsx";
import { Separator } from "../../Shared/Separator.tsx";
import { getWaitingReasonLabel, formatPausedModelLabel } from "../../../utils/taskStatus.ts";
import type { ProvidersInitStatus } from "../../../types/ui.ts";
import type { UnavailableServers } from "../../../types/api.ts";
import { UnavailableServersPopover } from "./UnavailableServersPopover.tsx";

export interface SystemStatusProps {
  isExecuting: boolean;
  isWaitingInput?: boolean;
  waitingReason?: string | null;
  isPaused?: boolean;
  pausedModel?: string | null;
  providerCount: number;
  unavailableCount?: number;
  providersInitStatus?: ProvidersInitStatus;
  unavailableServers?: UnavailableServers;
  autoMode?: boolean;
  onOpenEnvironment?: () => void;
}

interface ProvidersStatusBadgeProps {
  status: ProvidersInitStatus;
  count: number;
  unavailableCount: number;
  onToggleDetails?: () => void;
}

const ProvidersStatusBadge: React.FC<ProvidersStatusBadgeProps> = ({ status, count, unavailableCount, onToggleDetails }) => {
  const plural = count !== 1 ? "es" : "";

  switch (status) {
    case "loading":
      return (
        <span
          title="Inicializando proveedores…"
          aria-label="Inicializando proveedores"
          className="flex items-center gap-1.5 text-accent-400 animate-pulse font-medium"
        >
          <Loader2 className="w-3.5 h-3.5 xl:w-3 xl:h-3 animate-spin shrink-0" />
          <span className="hidden xl:inline">Inicializando proveedores…</span>
        </span>
      );
    case "ready":
      return (
        <span
          title={`${count} proveedor${plural} listos`}
          aria-label={`${count} proveedor${plural} listos`}
          className="flex items-center gap-1 text-emerald-400 font-medium"
        >
          <CheckCircle2 className="w-3.5 h-3.5 xl:w-3 xl:h-3 shrink-0" />
          <span className="hidden sm:inline tabular-nums">{count}</span>
          <span className="hidden xl:inline">
            proveedor{plural} listos
          </span>
        </span>
      );
    case "partial":
      return (
        <button
          type="button"
          onClick={onToggleDetails}
          title={`${count} proveedor${plural} · ${unavailableCount} caído${unavailableCount > 1 ? "s" : ""} (ver detalle)`}
          aria-label={`${count} proveedor${plural}, ${unavailableCount} caído${unavailableCount > 1 ? "s" : ""}`}
          className="flex items-center gap-1 text-yellow-300 font-medium hover:text-yellow-200 transition-colors cursor-pointer bg-yellow-950/30 px-1.5 py-0.5 rounded border border-yellow-800/50"
        >
          <AlertTriangle className="w-3.5 h-3.5 xl:w-3 xl:h-3 shrink-0" />
          <span className="hidden sm:inline tabular-nums">
            {count}
            <span className="hidden xl:inline"> proveedor{plural}</span> · {unavailableCount}
            <span className="hidden xl:inline"> caído{unavailableCount > 1 ? "s" : ""}</span>
          </span>
        </button>
      );
    default:
      return (
        <button
          type="button"
          onClick={onToggleDetails}
          title="Proveedores no disponibles (ver detalle)"
          aria-label="Proveedores no disponibles"
          className="flex items-center gap-1.5 text-rose-300 font-medium hover:text-rose-200 transition-colors cursor-pointer bg-rose-950/40 px-1.5 py-0.5 rounded border border-rose-800/60"
        >
          <XCircle className="w-3.5 h-3.5 xl:w-3 xl:h-3 shrink-0" />
          <span className="hidden xl:inline">Proveedores no disponibles</span>
        </button>
      );
  }
};

export const SystemStatus: React.FC<SystemStatusProps> = ({
  isExecuting,
  isWaitingInput = false,
  waitingReason = null,
  isPaused = false,
  pausedModel = null,
  providerCount,
  unavailableCount = 0,
  providersInitStatus = "ready",
  unavailableServers = {},
  autoMode = false,
  onOpenEnvironment,
}) => {
  const [showUnavailablePopover, setShowUnavailablePopover] = useState(false);
  const providersStatusWrapperRef = React.useRef<HTMLDivElement>(null);

  let statusType: StatusDotStatus;
  let statusLabel: string;
  let statusColorClass: string;

  if (isWaitingInput) {
    statusType = "approval";
    statusLabel = getWaitingReasonLabel(waitingReason);
    statusColorClass = "text-yellow-300 font-medium animate-pulse";
  } else if (isPaused) {
    statusType = "approval";
    statusLabel = pausedModel
      ? `Pausada (${formatPausedModelLabel(pausedModel)})`
      : "Pausada (modelo)";
    statusColorClass = "text-yellow-300 font-medium";
  } else if (isExecuting) {
    statusType = "running";
    statusLabel = "Ejecutando tarea";
    statusColorClass = "text-accent-300 font-medium";
  } else {
    statusType = unavailableCount > 0 ? "unverified" : "completed";
    statusLabel = "Core listo";
    statusColorClass = "text-slate-300 font-medium";
  }

  return (
    <div className="relative flex items-center gap-2 xl:gap-2.5 text-xs text-slate-400">
      <span title={statusLabel} className="flex items-center gap-2" aria-label={statusLabel}>
        <StatusDot status={statusType} />
        <span className={`${statusColorClass} hidden xl:inline`}>{statusLabel}</span>
      </span>

      <Separator className="hidden xl:inline-block" />

      {onOpenEnvironment && (
        <button
          type="button"
          onClick={onOpenEnvironment}
          title="Entorno PC: ver datos de la PC (carpetas resueltas) y límites del motor"
          aria-label="Entorno PC"
          className="flex items-center gap-1.5 p-1 xl:p-0 text-slate-300 hover:text-accent-300 hover:bg-slate-900 xl:hover:bg-transparent rounded transition-colors cursor-pointer"
        >
          <Laptop className="w-3.5 h-3.5 xl:w-3 xl:h-3 text-accent-400 shrink-0" />
          <span className="hidden xl:inline">Entorno PC</span>
        </button>
      )}

      <Separator className="hidden xl:inline-block" />

      <div ref={providersStatusWrapperRef} className="relative">
        <ProvidersStatusBadge
          status={providersInitStatus}
          count={providerCount}
          unavailableCount={unavailableCount}
          onToggleDetails={() => setShowUnavailablePopover((v) => !v)}
        />
        <UnavailableServersPopover
          unavailableServers={unavailableServers}
          isOpen={showUnavailablePopover}
          anchorRef={providersStatusWrapperRef}
          onClose={() => setShowUnavailablePopover(false)}
        />
      </div>

      <Separator className="hidden xl:inline-block" />

      <span
        title={
          autoMode
            ? "Guard: Auto — Las escrituras y comandos no piden aprobación interactiva (validadas por Decisión 3)."
            : "Guard: Interactivo — Las operaciones de modificación en el sistema requieren aprobación manual antes de actuar."
        }
        aria-label={`Guard: ${autoMode ? "Auto" : "Interactivo"}`}
        className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-xs ${autoMode
            ? "bg-yellow-950/30 text-yellow-300 border border-yellow-800/50 font-semibold"
            : "text-slate-400 hover:text-slate-300"
          }`}
      >
        {autoMode ? (
          <ShieldCheck className="w-3.5 h-3.5 xl:w-3 xl:h-3 text-yellow-400 shrink-0" />
        ) : (
          <Shield className="w-3.5 h-3.5 xl:w-3 xl:h-3 text-slate-400 shrink-0" />
        )}
        <span className="hidden xl:inline">Guard: {autoMode ? "Auto" : "Interactivo"}</span>
      </span>
    </div>
  );
};