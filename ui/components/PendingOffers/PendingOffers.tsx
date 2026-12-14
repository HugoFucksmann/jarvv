import type React from "react";
import { useState } from "react";
import { Brain, Repeat } from "lucide-react";
import type { PendingOfferDto } from "../../types/api.ts";

type Resolve = (body: { id: string; choice: "save" | "discard"; key?: string; value?: string; trigger?: string }) => Promise<string>;

interface PendingOffersProps {
  offers: PendingOfferDto[];
  onResolve: Resolve;
}

const BUTTON = "px-2.5 py-1 text-xs font-medium rounded-md border transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed";
const PRIMARY = `${BUTTON} bg-accent-500 text-slate-950 border-accent-500 hover:bg-accent-400`;
const SECONDARY = `${BUTTON} text-slate-300 bg-slate-900 border-slate-700 hover:bg-slate-800`;
const INPUT = "min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:outline-none focus:border-accent-500/60";

/** Una oferta: el hecho (clave y valor editables) o la rutina (con la frase que la activa). Nada se guarda sin «Guardar». */
const Offer: React.FC<{ offer: PendingOfferDto; onResolve: Resolve }> = ({ offer, onResolve }) => {
  const [key, setKey] = useState(offer.kind === "memory" ? offer.key : "");
  const [value, setValue] = useState(offer.kind === "memory" ? offer.value : "");
  const [trigger, setTrigger] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const resolve = async (choice: "save" | "discard") => {
    setBusy(true);
    const body = offer.kind === "memory" ? { id: offer.id, choice, key, value } : { id: offer.id, choice, trigger };
    setNote(await onResolve(body));
    setBusy(false);
  };

  const canSave = offer.kind === "memory" ? key.trim() !== "" && value.trim() !== "" : trigger.trim() !== "";
  return (
    <div className="flex items-start gap-2 rounded-lg border border-slate-800 bg-slate-900/80 px-3 py-2 text-sm text-slate-200">
      {offer.kind === "memory" ? <Brain className="w-4 h-4 mt-0.5 shrink-0 text-accent-400" /> : <Repeat className="w-4 h-4 mt-0.5 shrink-0 text-accent-400" />}
      <div className="flex-1 min-w-0 flex flex-col gap-1.5">
        {offer.kind === "memory" ? (
          <>
            <p>{offer.origin === "explicit" ? "¿Recuerdo esto?" : "¿Lo recuerdo para la próxima?"}</p>
            <div className="flex gap-1.5">
              <input className={INPUT} value={key} onChange={(e) => setKey(e.target.value)} aria-label="Qué es" />
              <input className={INPUT} value={value} onChange={(e) => setValue(e.target.value)} aria-label="Valor" />
            </div>
          </>
        ) : (
          <>
            <p>¿Guardo esto como rutina?</p>
            <ol className="list-decimal pl-5 text-xs text-slate-400">
              {offer.items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ol>
            <input className={INPUT} value={trigger} onChange={(e) => setTrigger(e.target.value)} placeholder="Frase que la activa (por ejemplo: modo trabajo)" aria-label="Frase que la activa" />
          </>
        )}
        {note && <p className="text-xs text-amber-300">{note}</p>}
        <div className="flex gap-1.5">
          <button type="button" className={PRIMARY} disabled={busy || !canSave} onClick={() => void resolve("save")}>
            Guardar
          </button>
          <button type="button" className={SECONDARY} disabled={busy} onClick={() => void resolve("discard")}>
            No
          </button>
        </div>
      </div>
    </div>
  );
};

/** Ofertas de guardar de la sesión (doc 06): hechos para la memoria y tareas como rutina. */
export const PendingOffers: React.FC<PendingOffersProps> = ({ offers, onResolve }) => (
  <div className="flex flex-col gap-1.5">
    {offers.map((offer) => (
      <Offer key={offer.id} offer={offer} onResolve={onResolve} />
    ))}
  </div>
);
