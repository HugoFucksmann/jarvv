/**
 * eval-decision/cli.ts — `npm run evald -- <comando>`.
 *
 *   extract                         trazas (jarvis-traces/) → casos nuevos en data/cases/
 *   list                            casos, etiquetas y recetas por punto
 *   label [--port=4180]             UI de etiquetado en http://127.0.0.1:4180
 *   check --point=P [--recipes=a,b] valida recetas sin llamar al modelo
 *   tiers [--point=P] [--refresh] [--from=receta]
 *                                   clasifica los casos etiquetados en regresión, difíciles y fallas (congelado en data/tiers/)
 *   run --point=P [--recipes=prod,a,b] [--set=regresion|dificil|falla] [--split=dev|holdout|all] [--proposals] [--model=…] [--url=…]
 *                                   corre las recetas y escribe el reporte en results/. Con --set, el split por defecto es all en
 *                                   regresión y dev en difíciles y fallas (se ajusta mirando dev y se confirma en holdout).
 */

import { join } from "node:path";
import { DEFAULT_DECISION_MODEL, DEFAULT_DECISION_URL, TIMEOUT_DECISION } from "../eval/core/config.ts";
import { extractAll } from "./extract.ts";
import { startLabelServer } from "./label.ts";
import { isPointId, POINTS } from "./points.ts";
import { loadRecipe, recipeNames, validateRecipe } from "./recipe.ts";
import { renderReport } from "./report.ts";
import { decisionAsker, type Run, runRecipe, splitOf, truthOf } from "./runner.ts";
import { loadCases, loadLabels, RESULTS_DIR, ROOT, writeText } from "./store.ts";
import { assignTiers, isTier, loadTiers, TIERS } from "./tiers.ts";
import type { Case, PointId, Signals } from "./types.ts";

function flags(argv: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const a of argv) {
    const m = a.match(/^--([\w-]+)(?:=(.*))?$/);
    if (m) out.set(m[1], m[2] ?? "true");
  }
  return out;
}

function pointFlag(f: Map<string, string>): PointId {
  const p = f.get("point") ?? "";
  if (!isPointId(p)) throw new Error(`--point tiene que ser uno de: ${Object.keys(POINTS).join(", ")}`);
  return p;
}

async function main(): Promise<void> {
  const [cmd = "list", ...rest] = process.argv.slice(2);
  const f = flags(rest);

  if (cmd === "extract") {
    const traces = f.get("traces") ?? join(ROOT, "..", "jarvis-traces");
    const summary = extractAll(traces);
    for (const [p, s] of Object.entries(summary)) console.log(`${p.padEnd(13)} ${String(s.before).padStart(4)} + ${s.added} nuevos`);
    return;
  }

  if (cmd === "list") {
    for (const p of Object.keys(POINTS) as PointId[]) {
      const cases = loadCases(p);
      const labels = loadLabels(p);
      const proposed = cases.filter((c) => c.proposal?.label).length;
      const tiers = [...loadTiers(p).values()];
      const count = TIERS.map((t) => `${t} ${tiers.filter((r) => r.tier === t).length}`).join(", ");
      console.log(`${p.padEnd(13)} casos ${String(cases.length).padStart(4)} · etiquetados ${String(labels.size).padStart(4)} · propuestas ${String(proposed).padStart(4)} · ${count} · recetas: ${recipeNames(p).join(", ")}`);
    }
    return;
  }

  if (cmd === "label") {
    const port = Number(f.get("port") ?? 4180);
    await startLabelServer(port);
    console.log(`Etiquetado en http://127.0.0.1:${port} (Ctrl+C para cortar)`);
    return;
  }

  if (cmd === "tiers") {
    const points = f.has("point") ? [pointFlag(f)] : (Object.keys(POINTS) as PointId[]);
    const from = f.get("from") ?? "captura";
    for (const point of points) {
      const cases = loadCases(point);
      const labels = loadLabels(point);
      let signalsOf = (c: Case): Signals | null => POINTS[point].prodSignals(c.prod.answers, c);
      if (from !== "captura") {
        // Las señales de una receta (p. ej. la variante que se acaba de pasar a ROOT); salen de la caché si ya se corrió.
        const recipe = await loadRecipe(point, from);
        const asker = decisionAsker({ url: f.get("url") ?? DEFAULT_DECISION_URL, model: f.get("model") ?? DEFAULT_DECISION_MODEL, timeoutMs: TIMEOUT_DECISION });
        const run = await runRecipe(recipe, cases, asker);
        const byId = new Map(run.rows.map((r) => [r.c.id, r.signals]));
        signalsOf = (c) => byId.get(c.id) ?? null;
      }
      const { rows, changed, removed } = assignTiers(point, cases, labels, signalsOf, { refresh: f.has("refresh"), from });
      const count = TIERS.map((t) => `${t} ${rows.filter((r) => r.tier === t).length}`).join(" · ");
      console.log(`${point.padEnd(13)} ${count} · ${changed} cambiaron${removed > 0 ? ` · ${removed} sin etiqueta válida` : ""}`);
    }
    return;
  }

  if (cmd === "check" || cmd === "run") {
    const point = pointFlag(f);
    const names = (f.get("recipes") ?? recipeNames(point).join(",")).split(",").map((s) => s.trim()).filter(Boolean);
    if (!names.includes("prod")) names.unshift("prod");
    const all = loadCases(point);
    const set = f.get("set");
    if (set !== undefined && !isTier(set)) throw new Error(`--set tiene que ser uno de: ${TIERS.join(", ")}`);
    const split = f.get("split") ?? (set === "regresion" ? "all" : "dev");
    const tiers = loadTiers(point);
    if (set !== undefined && tiers.size === 0) throw new Error(`No hay conjuntos para ${point}: corré \`npm run evald -- tiers\` primero.`);
    const cases = all.filter((c) => (split === "all" || splitOf(c) === split) && (set === undefined || tiers.get(c.id)?.tier === set));
    const recipes = await Promise.all(names.map((n) => loadRecipe(point, n)));
    let invalid = false;
    for (const r of recipes) {
      const problems = validateRecipe(r, all);
      if (problems.length > 0) {
        invalid = true;
        console.error(`✖ ${point}/${r.name}:\n  - ${problems.join("\n  - ")}`);
      } else console.log(`✔ ${point}/${r.name}`);
    }
    if (invalid) process.exitCode = 1;
    if (cmd === "check" || invalid) return;

    const model = f.get("model") ?? DEFAULT_DECISION_MODEL;
    const asker = decisionAsker({ url: f.get("url") ?? DEFAULT_DECISION_URL, model, timeoutMs: TIMEOUT_DECISION });
    const labels = loadLabels(point);
    const useProposals = f.has("proposals");
    const truth = (c: (typeof cases)[number]) => truthOf(c, labels, useProposals);
    const runs: Run[] = [];
    for (const r of recipes) {
      const progress = process.stdout.isTTY ? (n: number) => process.stdout.write(`\r${r.name}: ${n}/${cases.length}`) : undefined;
      const run = await runRecipe(r, cases, asker, progress);
      if (process.stdout.isTTY) process.stdout.write("\n");
      else console.log(`${r.name}: ${cases.length} casos`);
      runs.push(run);
    }
    const sourceOf = (c: (typeof cases)[number]) => labels.get(c.id)?.source ?? (c.proposal?.label ? "proposal" : "?");
    const report = renderReport({ point, runs, truth, split: set ? `${set} · ${split}` : split, useProposals, model, sourceOf });
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    const file = join(RESULTS_DIR, `${stamp}_${point}_${set ? `${set}_` : ""}${split}.md`);
    writeText(file, report);
    console.log(`\n${report}\n\nReporte: ${file}`);
    return;
  }

  throw new Error(`Comando desconocido: ${cmd}. Usá extract, list, label, check o run.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
