import type React from "react";
import { MessageCircle, X } from "lucide-react";
import type { SessionNotice as Notice } from "../../hooks/useJarvis.ts";

interface SessionNoticeProps {
  notice: Notice;
  onClarify: (choice: "task" | "new") => void;
  onOffer: (choice: "redo" | "skip" | "no") => void;
  onDismiss: () => void;
}

const BUTTON = "px-2.5 py-1 text-xs font-medium rounded-md border transition-colors cursor-pointer";
const PRIMARY = `${BUTTON} bg-accent-500 text-slate-950 border-accent-500 hover:bg-accent-400`;
const SECONDARY = `${BUTTON} text-slate-300 bg-slate-900 border-slate-700 hover:bg-slate-800`;

/** Lo que la sesión contesta fuera de una tarea (estado, charla, cola, nota anotada), una duda del enrutador o la oferta de seguir tras un reinicio (doc 05). */
export const SessionNotice: React.FC<SessionNoticeProps> = ({ notice, onClarify, onOffer, onDismiss }) => {
  const asks = notice.clarifyId !== undefined || notice.offer !== undefined;
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg border border-slate-800 bg-slate-900/80 px-3 py-2 text-sm text-slate-200">
      <MessageCircle className="w-4 h-4 mt-0.5 shrink-0 text-accent-400" />
      <div className="flex-1 min-w-0">
        <p className="whitespace-pre-wrap">{notice.text}</p>
        {notice.clarifyId !== undefined && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button type="button" className={PRIMARY} onClick={() => onClarify("task")}>
              Para la tarea en curso
            </button>
            <button type="button" className={SECONDARY} onClick={() => onClarify("new")}>
              Es algo nuevo
            </button>
          </div>
        )}
        {notice.offer !== undefined && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {notice.offer.uncertain !== null && (
              <button type="button" className={PRIMARY} onClick={() => onOffer("redo")}>
                Seguir (rehacer lo último)
              </button>
            )}
            <button type="button" className={notice.offer.uncertain !== null ? SECONDARY : PRIMARY} onClick={() => onOffer("skip")}>
              {notice.offer.uncertain !== null ? "Seguir (ya estaba)" : "Seguir"}
            </button>
            <button type="button" className={SECONDARY} onClick={() => onOffer("no")}>
              No
            </button>
          </div>
        )}
      </div>
      {!asks && (
        <button type="button" aria-label="Cerrar" onClick={onDismiss} className="shrink-0 text-slate-500 hover:text-slate-300 cursor-pointer">
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );
};
