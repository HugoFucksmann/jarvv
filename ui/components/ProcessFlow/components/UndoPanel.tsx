import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { jarvisApi } from "../../../services/jarvisApi.ts";
import type { UndoEntryDto, UndoResultDto } from "../../../services/jarvisApi.ts";

interface UndoPanelProps {
  /** Tarea ya terminada (sus llamadas no cambian más): el diario se consulta al mostrarla y después de cada deshacer. */
  taskId: string;
}

const COVERAGE_LABELS: Record<UndoEntryDto["coverage"], string> = {
  full: "completo",
  partial: "parcial: puede no ser todo",
  manual: "sin copia",
};

/**
 * Deshacer lo que hizo la tarea (doc de rediseño 07 §7): la lista de lo que se puede revertir, de lo más nuevo a lo más viejo, con los conflictos a la vista. Deshacer
 * también es escribir: se confirma UNA vez por lote, viendo qué se va a revertir. Nada se revierte solo.
 */
export const UndoPanel: React.FC<UndoPanelProps> = ({ taskId }) => {
  const [entries, setEntries] = useState<UndoEntryDto[]>([]);
  const [selected, setSelected] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<UndoResultDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    jarvisApi
      .undoPreview(taskId)
      .then((r) => setEntries(r.entries))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [taskId]);

  useEffect(() => {
    setResults(null);
    setSelected(null);
    load();
  }, [load]);

  if (entries.length === 0 && results === null) return null;

  const pending = selected === null ? [] : entries.filter((e) => selected.includes(e.id));
  const conflicts = pending.filter((e) => e.conflict !== null);

  const run = async (force: boolean) => {
    if (selected === null) return;
    setBusy(true);
    setError(null);
    try {
      const r = await jarvisApi.undo({ ids: selected, force });
      setResults(r.results);
      setSelected(null);
      load();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Deshacer" className="flex flex-col gap-2 rounded-xl bg-slate-900/50 border border-slate-800 text-xs px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 font-semibold text-slate-200">
          <RotateCcw className="w-3.5 h-3.5 text-accent-400" />
          Se puede deshacer ({entries.length})
        </span>
        {entries.length > 1 && selected === null && (
          <button type="button" onClick={() => setSelected(entries.map((e) => e.id))} className="text-[11px] text-accent-300 hover:text-accent-200 underline cursor-pointer">
            Deshacer todo
          </button>
        )}
      </div>

      {selected === null ? (
        <ul className="flex flex-col gap-1.5">
          {entries.map((e) => (
            <li key={e.id} className="flex items-center justify-between gap-2">
              <span className="text-slate-300 min-w-0">
                <span className="font-mono text-slate-500 mr-1.5">{e.tool}</span>
                {e.summary}
                {e.coverage !== "full" && <span className="text-amber-400 ml-1.5">({COVERAGE_LABELS[e.coverage]})</span>}
                {e.conflict !== null && (
                  <span className="text-rose-300 ml-1.5" title={e.conflict}>
                    · cambió después
                  </span>
                )}
              </span>
              <button type="button" onClick={() => setSelected([e.id])} className="shrink-0 text-[11px] text-accent-300 hover:text-accent-200 underline cursor-pointer">
                Deshacer
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-slate-200">Se va a revertir:</p>
          <ul className="list-disc pl-5 text-slate-300">
            {pending.map((e) => (
              <li key={e.id}>{e.summary}</li>
            ))}
          </ul>
          {conflicts.length > 0 && (
            <p className="flex items-start gap-1.5 text-rose-300">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              {conflicts.map((c) => c.conflict).join(" · ")}. Sin «Restaurar igual», eso no se toca.
            </p>
          )}
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => void run(false)} className="px-2.5 py-1 rounded bg-accent-600 hover:bg-accent-500 text-white disabled:opacity-50 cursor-pointer">
              Confirmar
            </button>
            {conflicts.length > 0 && (
              <button type="button" disabled={busy} onClick={() => void run(true)} className="px-2.5 py-1 rounded bg-rose-700 hover:bg-rose-600 text-white disabled:opacity-50 cursor-pointer">
                Restaurar igual
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => setSelected(null)} className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer">
              Cancelar
            </button>
          </div>
        </div>
      )}

      {results !== null && results.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-[11px]">
          {results.map((r) => (
            <li key={r.id} className={r.outcome === "undone" ? "text-emerald-400" : r.outcome === "conflict" ? "text-amber-300" : "text-rose-300"}>
              {r.outcome === "undone" ? "Revertido" : r.outcome === "conflict" ? "No se tocó (cambió después)" : "Falló"}: {r.detail}
            </li>
          ))}
        </ul>
      )}
      {error !== null && <p className="text-rose-300">{error}</p>}
    </section>
  );
};
