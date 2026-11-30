import type React from "react";
import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Check, Loader2, Pencil, Plus, Send, Sparkles, Trash2, X } from "lucide-react";
import type { ActionResult } from "../../../types/ui.ts";

interface ListReviewProps {
  /** Lista de pendientes que propuso el modelo, en orden: el primer ítem es el primer paso. */
  items: string[];
  /** Acepta la lista. Con `items`, es la lista que dejó el usuario tras editarla (el modelo no se consulta). */
  onConfirm: (items?: string[]) => ActionResult;
  onReject?: () => ActionResult;
  /** Pide al modelo que rehaga la lista con esta instrucción. */
  onModify?: (feedback: string) => ActionResult;
  onCancel: () => ActionResult;
}

const ICON_BTN_BASE =
  "inline-flex items-center justify-center w-8 h-8 rounded-lg border transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70";

const ROW_BTN =
  "p-1 rounded text-slate-500 hover:text-slate-100 hover:bg-slate-800 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-slate-500";

/** Un ítem del borrador: la clave estable permite reordenar sin que React pierda el foco del campo. */
interface DraftItem {
  key: number;
  text: string;
}

export const ListReview: React.FC<ListReviewProps> = ({ items, onConfirm, onReject, onModify, onCancel }) => {
  const [nextKey, setNextKey] = useState(items.length);
  const [draft, setDraft] = useState<DraftItem[]>(() => items.map((text, key) => ({ key, text })));
  const [showModifyPanel, setShowModifyPanel] = useState(false);
  const [feedbackText, setFeedbackText] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const cleaned = useMemo(() => draft.map((d) => d.text.trim()).filter((text) => text.length > 0), [draft]);
  const edited = cleaned.length !== items.length || cleaned.some((text, i) => text !== items[i]);
  const canConfirm = cleaned.length > 0 && !isSubmitting;

  const submit = async (action: () => ActionResult) => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await action();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirm = () => void submit(() => onConfirm(edited ? cleaned : undefined));

  const handleReject = () => void submit(onReject ?? onCancel);

  const handleSendModify = () => {
    const feedback = feedbackText.trim();
    if (!feedback || !onModify) return;
    void submit(async () => {
      if ((await onModify(feedback)) === false) return;
      setShowModifyPanel(false);
      setFeedbackText("");
    });
  };

  const updateText = (key: number, text: string) => setDraft((list) => list.map((d) => (d.key === key ? { ...d, text } : d)));
  const remove = (key: number) => setDraft((list) => list.filter((d) => d.key !== key));
  const move = (index: number, delta: -1 | 1) =>
    setDraft((list) => {
      const target = index + delta;
      if (target < 0 || target >= list.length) return list;
      const next = [...list];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  const add = () => {
    setDraft((list) => [...list, { key: nextKey, text: "" }]);
    setNextKey((k) => k + 1);
  };

  return (
    <div className="flex flex-col gap-3 p-4 bg-slate-900 border border-slate-800 rounded-xl shadow-md">
      {/* Encabezado */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          <Sparkles className="w-4 h-4 text-accent-400 shrink-0" />
          <span className="text-sm font-semibold text-slate-100">Lista de pendientes</span>
          <span className="text-xs text-slate-500 tabular-nums">
            ({cleaned.length} {cleaned.length === 1 ? "ítem" : "ítems"})
          </span>
          {edited && (
            <span className="text-[11px] px-2 py-0.5 rounded bg-accent-950/30 text-accent-300 border border-accent-800/50">
              Editada
            </span>
          )}
          <span className="text-[11px] px-2 py-0.5 rounded bg-yellow-950/30 text-yellow-300 border border-yellow-800/50">
            Confirmación requerida
          </span>
        </div>

        {/* Acciones por iconos: Aceptar, Pedir cambios al modelo, Cancelar */}
        <div className="flex items-center gap-1.5 shrink-0 ml-auto" role="group" aria-label="Acciones de la lista">
          <button
            type="button"
            disabled={!canConfirm}
            onClick={handleConfirm}
            title={edited ? "Aceptar la lista editada y ejecutar" : "Aceptar y ejecutar"}
            aria-label="Aceptar y ejecutar"
            className={`${ICON_BTN_BASE} border-accent-400/30 bg-accent-500 hover:bg-accent-400 text-slate-950 shadow-xs`}
          >
            {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4 stroke-[2.5]" />}
          </button>

          {onModify && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => setShowModifyPanel((v) => !v)}
              title={showModifyPanel ? "Cerrar el pedido de cambios" : "Pedirle cambios al modelo"}
              aria-label="Pedirle cambios al modelo"
              aria-expanded={showModifyPanel}
              className={`${ICON_BTN_BASE} ${
                showModifyPanel
                  ? "bg-accent-500/20 text-accent-300 border-accent-500/50"
                  : "bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white border-slate-700"
              }`}
            >
              <Pencil className="w-4 h-4" />
            </button>
          )}

          <button
            type="button"
            disabled={isSubmitting}
            onClick={handleReject}
            title="Cancelar la tarea"
            aria-label="Cancelar la tarea"
            className={`${ICON_BTN_BASE} text-rose-300 hover:text-rose-100 bg-rose-950/50 hover:bg-rose-900/50 border-rose-900/60`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {showModifyPanel && (
        <div className="p-3 rounded-lg border flex flex-col gap-2 bg-slate-950 border-accent-500/40">
          <div className="flex items-center justify-between text-xs font-medium text-slate-200">
            <span>Indica qué cambiar y el modelo rehace la lista (se descartan tus ediciones sin aceptar):</span>
            <button
              type="button"
              onClick={() => setShowModifyPanel(false)}
              title="Cerrar panel"
              aria-label="Cerrar panel"
              className="p-0.5 rounded text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={feedbackText}
              onChange={(e) => setFeedbackText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && feedbackText.trim() && !isSubmitting) handleSendModify();
                if (e.key === "Escape") setShowModifyPanel(false);
              }}
              placeholder="Ej: Agregar un paso para comprimir el resultado en un zip..."
              className="flex-1 min-w-0 px-3 py-2 bg-slate-900 border border-slate-700 focus:border-accent-500/70 focus:ring-2 focus:ring-accent-500/20 rounded-md text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none transition-colors"
              autoFocus
            />
            <button
              type="button"
              disabled={!feedbackText.trim() || isSubmitting}
              onClick={handleSendModify}
              title="Enviar el pedido y rehacer la lista"
              className="px-3 py-2 font-semibold text-xs rounded-md transition-colors flex items-center gap-1.5 bg-accent-500 hover:bg-accent-400 text-slate-950 cursor-pointer disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500 disabled:hover:bg-slate-800 shrink-0"
            >
              {isSubmitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              <span>Rehacer lista</span>
            </button>
          </div>
        </div>
      )}

      {/* Ítems: editables, reordenables y borrables */}
      <ol className="flex flex-col divide-y divide-slate-800/80 border-t border-slate-800 pt-1">
        {draft.map((item, idx) => (
          <li key={item.key} className="flex items-start gap-2 py-2 text-sm">
            <span className="font-mono text-xs text-slate-500 w-5 tabular-nums mt-2 shrink-0">{idx + 1}.</span>
            <textarea
              value={item.text}
              onChange={(e) => updateText(item.key, e.target.value)}
              rows={Math.min(4, Math.max(1, Math.ceil(item.text.length / 80)))}
              disabled={isSubmitting}
              aria-label={`Ítem ${idx + 1}`}
              className="flex-1 min-w-0 resize-none px-2 py-1.5 bg-transparent border border-transparent hover:border-slate-700 focus:border-accent-500/70 focus:bg-slate-950 rounded-md text-slate-100 leading-relaxed focus:outline-none transition-colors"
            />
            <div className="flex items-center shrink-0 mt-1">
              <button type="button" disabled={idx === 0 || isSubmitting} onClick={() => move(idx, -1)} title="Subir" aria-label={`Subir ítem ${idx + 1}`} className={ROW_BTN}>
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
              <button type="button" disabled={idx === draft.length - 1 || isSubmitting} onClick={() => move(idx, 1)} title="Bajar" aria-label={`Bajar ítem ${idx + 1}`} className={ROW_BTN}>
                <ArrowDown className="w-3.5 h-3.5" />
              </button>
              <button type="button" disabled={isSubmitting} onClick={() => remove(item.key)} title="Quitar" aria-label={`Quitar ítem ${idx + 1}`} className={ROW_BTN}>
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </li>
        ))}
      </ol>

      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          disabled={isSubmitting}
          onClick={add}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 border border-slate-700 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <Plus className="w-3.5 h-3.5" />
          Agregar ítem
        </button>
        {cleaned.length === 0 && <span className="text-xs text-rose-300">La lista no puede quedar vacía.</span>}
      </div>
    </div>
  );
};
