/**
 * eval-decision/report.ts — El reporte de una ronda: recetas contra prod en un punto, por opción, con el costo de cada error y el barrido de umbrales.
 */

import { POINTS, prodOutcome } from "./points.ts";
import { metricsOf, type Metrics, type Run, sweep } from "./runner.ts";
import { marginOf } from "./tiers.ts";
import type { Case, PointId } from "./types.ts";

/** Cuánto se mueven las señales del modelo de decisión entre dos corridas iguales (medido: ~0,03 en D2). Un cambio de decisión con menos que esto es ruido. */
export const NOISE = 0.05;

/** Debajo de esta cantidad de casos de una opción el reporte avisa que no alcanza para concluir (doc 10 §8). */
export const MIN_PER_LABEL = 30;

const pct = (a: number, b: number): string => (b === 0 ? "—" : `${((100 * a) / b).toFixed(0)} %`);

/** Distintos textos de pregunta capturados en el punto: si hay más de uno, ROOT cambió el prompt entre capturas y `prod` mezcla versiones. */
function promptVersions(cases: readonly Case[]): number {
  const versions = new Set(
    cases.map((c) => JSON.stringify(Object.entries(c.captured).map(([k, q]) => [k, q.type, q.instructions.replace(/^PART:[\s\S]*\n/, "")]))),
  );
  return versions.size;
}

export interface ReportInput {
  readonly point: PointId;
  readonly runs: readonly Run[];
  readonly truth: (c: Case) => readonly string[] | null;
  readonly split: string;
  readonly useProposals: boolean;
  readonly model: string;
  /** De dónde salió la etiqueta de cada caso (`user`, `claude`, `proposal`). */
  readonly sourceOf?: (c: Case) => string;
}

export function renderReport(input: ReportInput): string {
  const point = POINTS[input.point];
  const { runs, truth } = input;
  const cases = runs[0]?.rows.map((r) => r.c) ?? [];
  const labeled = cases.filter((c) => truth(c) !== null);
  const metrics = runs.map((r) => metricsOf(point, r.rows, truth));
  const lines: string[] = [];

  lines.push(`# ${input.point} — ${point.about}`, "");
  lines.push(`Modelo: ${input.model} · conjunto: ${input.split} · casos: ${cases.length} · con etiqueta: ${labeled.length}${input.useProposals ? " (incluye propuestas sin confirmar)" : ""}`, "");

  const warnings: string[] = [];
  const bySource = new Map<string, number>();
  for (const c of labeled) {
    const s = input.sourceOf?.(c) ?? "?";
    bySource.set(s, (bySource.get(s) ?? 0) + 1);
  }
  if ((bySource.get("claude") ?? 0) > 0) warnings.push(`${bySource.get("claude")} de ${labeled.length} etiquetas las puso Claude leyendo cada caso, sin confirmar por el usuario.`);
  if (input.useProposals) {
    warnings.push(
      "Las etiquetas incluyen propuestas sin confirmar: sirve para probar el circuito, no para elegir receta. Las propuestas salen de lo que prod eligió y salió bien (o de respuestas muy seguras de prod): favorecen a prod, y los casos donde prod se equivocó quedan para revisar.",
    );
  }
  const labels = [...new Set(labeled.flatMap((c) => truth(c)?.[0] ?? []))];
  const few = labels.filter((l) => labeled.filter((c) => truth(c)?.[0] === l).length < MIN_PER_LABEL);
  if (few.length > 0) warnings.push(`Menos de ${MIN_PER_LABEL} casos en: ${few.join(", ")}. Las diferencias en esas opciones no alcanzan para concluir.`);
  const missing = point.labels(cases[0] ?? (null as never)).filter((l) => !labels.includes(l));
  if (cases.length > 0 && input.point !== "route" && input.point !== "tool" && missing.length > 0) warnings.push(`Sin casos etiquetados de: ${missing.join(", ")}.`);
  const prodRun = runs.find((r) => r.recipe.name === "prod");
  if (prodRun !== undefined) {
    const answered = prodRun.rows.filter((r) => r.outcome !== null && r.signals !== null);
    const flipped = answered.filter((r) => r.outcome !== prodOutcome(r.c));
    const gap = (r: (typeof answered)[number]): number => {
      const before = point.prodSignals(r.c.prod.answers, r.c);
      return Math.max(0, ...Object.keys(before).map((k) => Math.abs((r.signals?.[k] ?? 0) - before[k]) || 0));
    };
    const noise = flipped.filter((r) => gap(r) <= NOISE);
    const drift = flipped.filter((r) => gap(r) > NOISE);
    const ids = (rs: typeof flipped) => `${rs.slice(0, 5).map((r) => r.c.id).join(", ")}${rs.length > 5 ? "…" : ""}`;
    if (noise.length > 0) {
      warnings.push(
        `prod, corrido de nuevo, cambia de decisión en ${noise.length} de ${answered.length} casos por ruido del modelo (las señales se movieron ≤ ${NOISE} y el caso estaba casi empatado: ${ids(noise)}). Una diferencia entre recetas de ese tamaño no es una mejora.`,
      );
    }
    if (drift.length > 0) {
      warnings.push(`prod, corrido de nuevo, decide distinto que en la traza en ${drift.length} de ${answered.length} casos con señales que se movieron más de ${NOISE} (${ids(drift)}): cambió el modelo o el servidor desde la captura.`);
    }
  }
  if (promptVersions(cases) > 1) warnings.push(`Los casos tienen ${promptVersions(cases)} versiones distintas de las preguntas de ROOT: \`prod\` mezcla prompts viejos y nuevos.`);
  if (warnings.length > 0) lines.push("## Avisos", "", ...warnings.map((w) => `- ${w}`), "");

  lines.push("## Resultado", "");
  lines.push("| receta | aciertos | errores | duda | sin respuesta | costo | costo/caso | margen | ms | tokens |", "|---|---|---|---|---|---|---|---|---|---|");
  runs.forEach((r, i) => {
    const m = metrics[i];
    // Margen medio sobre los casos con etiqueta (0 si no acierta): en los difíciles, si la variante gana seguridad aunque acierte lo mismo.
    const margins = r.rows.flatMap((row) => {
      const t = truth(row.c);
      if (t === null) return [];
      return [row.signals === null ? 0 : (marginOf(row.c, t, row.signals, r.zones) ?? 0)];
    });
    const margin = margins.length ? (margins.reduce((a, b) => a + b, 0) / margins.length).toFixed(2) : "—";
    lines.push(
      `| ${r.recipe.name} | ${m.right}/${m.n} (${pct(m.right, m.n)}) | ${m.wrong} | ${m.doubt} | ${m.errors} | ${m.cost.toFixed(1)} | ${m.n ? (m.cost / m.n).toFixed(2) : "—"} | ${margin} | ${m.msMean.toFixed(0)} | ${m.tokensMean.toFixed(0)} |`,
    );
  });
  lines.push("", "Margen: con cuánto acierta cada caso (D1/D2: probabilidad de la opción correcta; sí/no: distancia de la señal a su corte), 0 si falla.");
  lines.push("", "Costo: cada error pesa lo que declara `decisionPoints.ts` (alto 3, bajo 1; elegir otra ruta o herramienta, 1); una duda, 0,5; sin respuesta, 1.", "");

  lines.push("## Por opción", "", "Acierto: de los casos que eran esa opción, cuántos terminaron en ella. Precisión: de los que terminaron en ella, cuántos lo eran.", "");
  const allLabels = [...new Set(metrics.flatMap((m) => Object.keys(m.perLabel)))].sort();
  lines.push(`| opción | casos | ${runs.map((r) => `${r.recipe.name} acierto | ${r.recipe.name} precisión`).join(" | ")} |`);
  lines.push(`|---|---|${runs.map(() => "---|---").join("|")}|`);
  for (const l of allLabels) {
    const n = metrics[0].perLabel[l]?.n ?? 0;
    const cells = metrics.map((m: Metrics) => {
      const p = m.perLabel[l];
      return p === undefined ? "— | —" : `${pct(p.hit, p.n)} | ${pct(p.chosenRight, p.chosen)}`;
    });
    lines.push(`| ${l} | ${n} | ${cells.join(" | ")} |`);
  }
  lines.push("");

  runs.forEach((r, i) => {
    const conf = metrics[i].confusion;
    const wants = Object.keys(conf).sort();
    if (wants.length === 0) return;
    const gots = [...new Set(wants.flatMap((w) => Object.keys(conf[w])))].sort();
    lines.push(`### Confusión de ${r.recipe.name} (fila: correcta, columna: decisión)`, "");
    lines.push(`| | ${gots.join(" | ")} |`, `|---|${gots.map(() => "---").join("|")}|`);
    for (const w of wants) lines.push(`| ${w} | ${gots.map((g) => conf[w][g] ?? 0).join(" | ")} |`);
    lines.push("");
  });

  if (runs.length > 1) {
    const base = runs[0];
    for (const r of runs.slice(1)) {
      const changed = r.rows
        .map((row, i) => ({ row, prod: base.rows[i] }))
        .filter(({ row, prod }) => row.outcome !== prod.outcome && truth(row.c) !== null);
      if (changed.length === 0) continue;
      const better = changed.filter(({ row }) => truth(row.c)?.includes(row.outcome ?? "")).length;
      const worse = changed.filter(({ prod }) => truth(prod.c)?.includes(prod.outcome ?? "")).length;
      lines.push(`## Casos que cambian: ${base.recipe.name} → ${r.recipe.name} (${better} mejoran, ${worse} empeoran)`, "");
      lines.push("| caso | correcta | antes | ahora | estado (inicio) |", "|---|---|---|---|---|");
      for (const { row, prod } of changed) {
        const state = row.c.state.replace(/\s+/g, " ").slice(0, 110).replace(/\|/g, "/");
        lines.push(`| ${row.c.id} | ${truth(row.c)?.join("/")} | ${prod.outcome} | ${row.outcome} | ${state} |`);
      }
      lines.push("");
    }
  }

  const sweepable = runs.filter((r) => Object.keys(r.zones).length > 0);
  if (sweepable.length > 0 && labeled.length > 0) {
    lines.push("## Umbrales", "", "El mejor corte de cada señal con las respuestas ya guardadas (sin llamar al modelo), dejando las demás como están.", "");
    lines.push("| receta | señal | hoy (reject–accept) | mejor | costo hoy → mejor | aciertos / errores / duda con el mejor |", "|---|---|---|---|---|---|");
    for (const r of sweepable) {
      for (const s of sweep(point, r, truth)) {
        const z = r.zones[s.signal];
        lines.push(
          `| ${r.recipe.name} | ${s.signal} | ${z.reject}–${z.accept} | ${s.best.reject}–${s.best.accept} | ${s.currentCost.toFixed(1)} → ${s.best.cost.toFixed(1)} | ${s.best.right} / ${s.best.wrong} / ${s.best.doubt} |`,
        );
      }
    }
    lines.push("", "Un corte que solo mejora en dev hay que confirmarlo en holdout antes de pasarlo a `thresholds.ts`.", "");
  }

  return lines.join("\n");
}
