import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { jarvisApi } from "../../../services/jarvisApi.ts";
import type { MemoryFactDto, RoutineDto } from "../../../types/api.ts";
import { GroupHeading, SectionHeader } from "../components/FieldPrimitives.tsx";

const ORIGIN_LABEL: Record<string, string> = {
  explicit: "lo pediste",
  answer: "respondiste una pregunta",
  correction: "corregiste una tarea",
  manual: "a mano",
};

const INPUT = "min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:outline-none focus:border-accent-500/60";
const ICON_BUTTON = "shrink-0 p-1 text-slate-500 hover:text-rose-300 cursor-pointer";

const dateOf = (ms?: number): string => (ms ? new Date(ms).toLocaleDateString() : "—");

/** Memoria (doc 06): los hechos que Jarvis recuerda y las rutinas. Se guardan solo con confirmación; acá se ven, se agregan a mano y se borran. */
export const MemorySection: React.FC = () => {
  const [facts, setFacts] = useState<MemoryFactDto[]>([]);
  const [routines, setRoutines] = useState<RoutineDto[]>([]);
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [m, r] = await Promise.all([jarvisApi.listMemory(), jarvisApi.listRoutines()]);
      setFacts(m.facts);
      setRoutines(r.routines);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo leer la memoria.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (action: () => Promise<unknown>) => {
    setError(null);
    try {
      await action();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo completar.");
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <SectionHeader
        title="Memoria"
        description="Lo que Jarvis recuerda entre tareas. Nada se guarda sin tu confirmación, y nunca claves ni tokens. Decí «acordate que…» para agregar un dato."
      />
      {error && <p className="text-xs text-amber-300">{error}</p>}

      <GroupHeading title="Datos" subtitle={`${facts.length} guardados`} />
      <div className="flex flex-col gap-1">
        {facts.length === 0 && <p className="text-xs text-slate-500">Todavía no hay datos guardados.</p>}
        {facts.map((f) => (
          <div key={f.key} className="flex items-start gap-2 rounded-md border border-slate-800 px-2 py-1.5 text-xs">
            <div className="flex-1 min-w-0">
              <span className="font-medium text-slate-200">{f.key}</span>: <span className="text-slate-300 break-all">{f.value}</span>
              <div className="text-[11px] text-slate-500">
                {ORIGIN_LABEL[f.origin ?? "manual"] ?? f.origin} · guardado {dateOf(f.createdAt)} · último uso {dateOf(f.lastUsedAt)}
              </div>
            </div>
            <button type="button" className={ICON_BUTTON} aria-label={`Olvidar ${f.key}`} onClick={() => void run(() => jarvisApi.forget(f.key))}>
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
        <form
          className="flex gap-1.5 pt-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (!key.trim() || !value.trim()) return;
            void run(async () => {
              await jarvisApi.remember(key, value);
              setKey("");
              setValue("");
            });
          }}
        >
          <input className={INPUT} value={key} onChange={(e) => setKey(e.target.value)} placeholder="Qué es (carpeta de proyectos)" aria-label="Qué es" />
          <input className={INPUT} value={value} onChange={(e) => setValue(e.target.value)} placeholder="Valor (D:\Proyectos)" aria-label="Valor" />
          <button type="submit" className="px-2.5 py-1 text-xs font-medium rounded-md border border-slate-700 text-slate-200 hover:bg-slate-800 cursor-pointer">
            Agregar
          </button>
        </form>
      </div>

      <GroupHeading title="Rutinas" subtitle="Se crean al terminar una tarea de varios pasos" />
      <div className="flex flex-col gap-1">
        {routines.length === 0 && <p className="text-xs text-slate-500">No hay rutinas.</p>}
        {routines.map((r) => (
          <div key={r.name} className="flex items-start gap-2 rounded-md border border-slate-800 px-2 py-1.5 text-xs">
            <div className="flex-1 min-w-0">
              <span className="font-medium text-slate-200">{r.name}</span> <span className="text-slate-500">(«{r.triggers.join("», «")}»)</span>
              <ol className="list-decimal pl-5 text-slate-400">
                {r.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ol>
            </div>
            <button type="button" className={ICON_BUTTON} aria-label={`Borrar la rutina ${r.name}`} onClick={() => void run(() => jarvisApi.deleteRoutine(r.name))}>
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};
