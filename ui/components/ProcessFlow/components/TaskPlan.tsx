import type React from "react";
import { useState } from "react";
import { ChevronDown, ChevronRight, ListChecks } from "lucide-react";
import type { PlanItemDto, PlanItemState } from "../../../types/api.ts";

interface TaskPlanProps {
  plan: PlanItemDto[];
}

const STATE_LABELS: Record<PlanItemState, string> = {
  pending: "pendiente",
  running: "en curso",
  done: "hecho",
  failed: "falló",
  replaced: "reescrito",
  dropped: "abandonado",
};

const STATE_CLASSES: Record<PlanItemState, string> = {
  pending: "text-slate-400",
  running: "text-accent-300",
  done: "text-emerald-400",
  failed: "text-amber-400",
  replaced: "text-slate-500 line-through",
  dropped: "text-rose-400 line-through",
};

const DROP_LABELS: Record<NonNullable<PlanItemDto["dropReason"]>, string> = {
  user_removed: "lo quitaste",
  gave_up: "no se pudo hacer",
  blocked_by_failed: "dependía de uno que no se pudo",
  replanned: "cambió por tu nota",
};

/** El plan de la tarea: cada ítem con su estado; los reescritos y abandonados quedan tachados con el motivo. */
export const TaskPlan: React.FC<TaskPlanProps> = ({ plan }) => {
  const [expanded, setExpanded] = useState(true);
  if (plan.length === 0) return null;
  const items = [...plan].sort((a, b) => a.order - b.order);
  const done = items.filter((item) => item.state === "done").length;
  const open = items.filter((item) => item.state === "pending" || item.state === "running" || item.state === "failed").length;

  return (
    <section aria-label="Plan de la tarea" className="flex flex-col rounded-xl bg-slate-900/50 border border-slate-800 text-xs">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-slate-900/80 rounded-xl transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          {expanded ? <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" /> : <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
          <ListChecks className="w-3.5 h-3.5 text-accent-400 shrink-0" />
          <span className="font-semibold text-slate-200">Plan</span>
          <span className="text-slate-400">
            · {done} hecho{done === 1 ? "" : "s"} · {open} por hacer
          </span>
        </div>
        <span className="text-[11px] text-slate-500 shrink-0">{expanded ? "Ocultar" : "Ver detalle"}</span>
      </button>
      {expanded && (
        <ol className="flex flex-col gap-1.5 border-t border-slate-800 px-3.5 py-2.5 max-h-64 overflow-y-auto">
          {items.map((item) => (
            <li key={item.id} className="flex items-baseline gap-2">
              <span className={`shrink-0 w-20 ${STATE_CLASSES[item.state]}`}>{STATE_LABELS[item.state]}</span>
              <span className={item.state === "replaced" || item.state === "dropped" ? "text-slate-500 line-through" : "text-slate-200"}>{item.goal}</span>
              {item.dropReason !== null && <span className="text-slate-500 shrink-0">({DROP_LABELS[item.dropReason]})</span>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
};
