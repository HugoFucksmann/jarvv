/**
 * eval-decision/cli.ts — `npm run evald -- <comando>`.
 *
 *   extract                         trazas (jarvis-traces/) → casos nuevos en data/cases/
 *   list                            casos, etiquetas y recetas por punto
 *   label [--port=4180]             UI de etiquetado en http://127.0.0.1:4180
 *   check --point=P [--recipes=a,b] valida recetas sin llamar al modelo
 *   synth [--point=P] [--source=synthetic|real|all]
 *                                   casos desde entradas (data/<source>/inputs/): arma la consulta con el constructor de ROOT y pregunta al modelo
 *   tiers [--point=P] [--refresh] [--from=receta]
 *                                   clasifica los casos etiquetados en regresión, difíciles y fallas (congelado en data/tiers/)
 *   live [--tasks=a,b] [--label=prod] [--server=http://127.0.0.1:3000] [--sandbox=…] [--timeout=300]
 *                                   corre las tareas de data/live/tasks.jsonl contra un ROOT en marcha y escribe results/<fecha>_live_<label>.md y .json
 *   live --compare=<antes.json>,<después.json>
 *                                   compara dos corridas reales: tareas que se rompieron o arreglaron, llamadas, rechazos y tiempo
 *   coverage [--point=P]            casos por opción de ROOT en cada punto; marca las opciones sin casos, con pocos o sin holdout
 *   pools [--point=P] [--refresh]   corre todas las recetas y separa los casos etiquetados: hold (todas aciertan) y foco (alguna falla o duda); congelado en data/pools/
 *   summary [--point=a,b] [--folder=real,synthetic,GH] [--split=dev|holdout] [--pool=foco|hold|all] [--model=…] [--url=…]
 *                                   todas las etapas con todas sus recetas: prod y la mejor variante (por dev) con el acierto total, por dev, holdout y por
 *                                   carpeta de datos (las carpetas extra como synthetic/GH aparecen solas). Escribe results/<fecha>_summary.md
 *                                   con pools hechos, por defecto mide sobre foco y agrega la columna hold (cuántos casos de control conserva cada receta)
 *   run --point=P [--recipes=prod,a,b] [--source=real|synthetic|all] [--folder=GH,…] [--set=regresion|dificil|falla] [--pool=foco|hold] [--split=dev|holdout|all] [--proposals] [--model=…] [--url=…]
 *                                   corre las recetas y escribe el reporte en results/. Con --set, el split por defecto es all en
 *                                   regresión y dev en difíciles y fallas (se ajusta mirando dev y se confirma en holdout).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_DECISION_MODEL, DEFAULT_DECISION_URL, TIMEOUT_DECISION } from "../eval/core/config.ts";
import { extractAll } from "./extract.ts";
import { startLabelServer } from "./label.ts";
import { isPointId, POINTS } from "./points.ts";
import { loadRecipe, recipeNames, validateRecipe } from "./recipe.ts";
import { renderReport } from "./report.ts";
import { decisionAsker, type Run, runRecipe, splitOf, truthOf } from "./runner.ts";
import { extraFolders, loadCases, loadLabels, readJsonl, RESULTS_DIR, ROOT, writeText } from "./store.ts";
import { folderOf, renderSummary, summarizePoint } from "./summary.ts";
import { synthPoint } from "./synth.ts";
import { assignTiers, isTier, loadTiers, TIERS } from "./tiers.ts";
import { coverageOf } from "./coverage.ts";
import { compareLive, defaultSandbox, httpApi, type LiveResult, type LiveRun, type LiveTask, liveTasksFile, renderLive, runLiveTask } from "./live.ts";
import { assignPools, isPool, loadPools, poolOf, POOLS } from "./pools.ts";
import type { Case, PointId, Questions, Signals } from "./types.ts";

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
      const pools = [...loadPools(p).values()];
      const count = [...TIERS.map((t) => `${t} ${tiers.filter((r) => r.tier === t).length}`), ...POOLS.map((k) => `${k} ${pools.filter((r) => r.pool === k).length}`)].join(", ");
      const by = (fo: string, sp: string) => cases.filter((c) => folderOf(c) === fo && c.split === sp).length;
      const folders = [...new Set(cases.map(folderOf))];
      const sets = folders.map((fo) => `${fo} ${by(fo, "dev")}+${by(fo, "holdout")}`).join(" · ");
      console.log(`${p.padEnd(14)} ${sets} (dev+holdout) · etiquetados ${String(labels.size).padStart(3)} · propuestas ${String(proposed).padStart(3)} · ${count} · recetas: ${recipeNames(p).join(", ")}`);
    }
    return;
  }

  if (cmd === "label") {
    const port = Number(f.get("port") ?? 4180);
    await startLabelServer(port);
    console.log(`Etiquetado en http://127.0.0.1:${port} (Ctrl+C para cortar)`);
    return;
  }

  if (cmd === "synth") {
    const points = f.has("point") ? [pointFlag(f)] : (Object.keys(POINTS) as PointId[]);
    const sources = f.get("source") === "real" ? (["real"] as const) : f.get("source") === "synthetic" ? (["synthetic"] as const) : (["real", "synthetic"] as const);
    const asker = decisionAsker({ url: f.get("url") ?? DEFAULT_DECISION_URL, model: f.get("model") ?? DEFAULT_DECISION_MODEL, timeoutMs: TIMEOUT_DECISION });
    const ask = async (state: string, questions: Questions) => {
      const r = await asker.ask(state, questions);
      if (!r.ok) throw new Error(`el modelo no respondió: ${r.error}`);
      return { answers: r.answers };
    };
    const only = f.get("folder")?.split(",");
    for (const point of points)
      for (const source of sources)
        for (const folder of [undefined, ...extraFolders(source)]) {
          if (only !== undefined && !only.includes(folder ?? source)) continue;
          const { cases, written, skipped } = await synthPoint(point, source, ask, undefined, folder);
          if (cases > 0) console.log(`${point.padEnd(15)} ${(folder ?? source).padEnd(10)} ${cases} entradas · ${written} casos escritos${skipped.length > 0 ? ` · ${skipped.length} salteadas` : ""}`);
          for (const s of skipped) console.log(`  ⚠ ${point}/${s}`);
        }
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

  if (cmd === "live") {
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    if (f.has("compare")) {
      const [a, b] = (f.get("compare") ?? "").split(",");
      if (!a || !b) throw new Error("--compare=<antes.json>,<después.json>");
      const read = (p: string) => JSON.parse(readFileSync(p, "utf8")) as LiveRun;
      const report = compareLive(read(a), read(b));
      const file = join(RESULTS_DIR, `${stamp}_live_compare.md`);
      writeText(file, report);
      console.log(`${report}\n\nReporte: ${file}`);
      return;
    }
    const only = f.get("tasks")?.split(",");
    const tasks = readJsonl<LiveTask>(liveTasksFile()).filter((t) => only === undefined || only.includes(t.id));
    if (tasks.length === 0) throw new Error(`No hay tareas en ${liveTasksFile()}${only ? ` con id ${only.join(", ")}` : ""}.`);
    const label = f.get("label") ?? "prod";
    const api = httpApi(f.get("server") ?? "http://127.0.0.1:3000");
    const sandbox = f.get("sandbox") ?? defaultSandbox();
    const tracesDir = f.get("traces") ?? join(ROOT, "..", "jarvis-traces");
    const timeoutMs = Number(f.get("timeout") ?? 300) * 1000;
    const results: LiveResult[] = [];
    for (const t of tasks) {
      console.log(`▶ ${t.id}: ${t.about}`);
      let r: LiveResult;
      try {
        r = await runLiveTask(t, { api, sandbox, tracesDir, timeoutMs, log: (s) => console.log(s) });
      } catch (e) {
        r = { id: t.id, taskId: null, pass: false, checks: [], state: "error", stopReason: null, ms: 0, calls: 0, rejected: 0, questions: 0, approvals: 0, decisions: {}, error: e instanceof Error ? e.message : String(e) };
      }
      console.log(`  ${r.pass ? "✔" : "✖"} ${r.state} · ${r.calls} llamadas${r.error ? ` · ${r.error}` : ""}${r.checks.filter((c) => !c.ok).map((c) => `\n    ✖ ${c.what}${c.detail ? ` (${c.detail})` : ""}`).join("")}`);
      results.push(r);
    }
    const run: LiveRun = { label, at: new Date().toISOString(), results };
    const base = join(RESULTS_DIR, `${stamp}_live_${label.replace(/[^\w.-]+/g, "_")}`);
    writeText(`${base}.json`, JSON.stringify(run, null, 2));
    writeText(`${base}.md`, renderLive(run));
    console.log(`\n${renderLive(run)}\n\nReporte: ${base}.md · para comparar: ${base}.json\nCasos reales nuevos de estas trazas: npm run evald -- extract`);
    return;
  }

  if (cmd === "coverage") {
    const points = f.has("point") ? [pointFlag(f)] : (Object.keys(POINTS) as PointId[]);
    let gaps = 0;
    for (const point of points) {
      const rows = coverageOf(point, loadCases(point), loadLabels(point), loadPools(point));
      console.log(`\n${point}`);
      for (const r of rows) {
        if (r.gap !== null) gaps++;
        console.log(`  ${r.gap === null ? "✔" : "✖"} ${r.option.padEnd(16)} real ${String(r.real).padStart(3)} · sint ${String(r.synthetic).padStart(3)} · dev ${String(r.dev).padStart(3)} · holdout ${String(r.holdout).padStart(3)} · foco ${String(r.foco).padStart(3)} · hold ${String(r.hold).padStart(3)}${r.gap ? `  ← ${r.gap}` : ""}`);
      }
    }
    console.log(`\n${gaps === 0 ? "Todas las opciones tienen casos suficientes." : `${gaps} opciones sin casos suficientes.`}`);
    if (gaps > 0) process.exitCode = 1;
    return;
  }

  if (cmd === "pools") {
    const points = f.has("point") ? [pointFlag(f)] : (Object.keys(POINTS) as PointId[]);
    const asker = decisionAsker({ url: f.get("url") ?? DEFAULT_DECISION_URL, model: f.get("model") ?? DEFAULT_DECISION_MODEL, timeoutMs: TIMEOUT_DECISION });
    for (const point of points) {
      const labels = loadLabels(point);
      const truth = (c: Case) => truthOf(c, labels, false);
      const all = loadCases(point);
      const old = loadPools(point);
      // Solo hace falta correr los casos nuevos o con la etiqueta cambiada; con --refresh, todos.
      const cases = all.filter((c) => truth(c) !== null && (f.has("refresh") || old.get(c.id)?.labelAt !== labels.get(c.id)?.at));
      const runs: Run[] = [];
      for (const name of recipeNames(point)) {
        const r = await loadRecipe(point, name);
        if (validateRecipe(r, all).length > 0) {
          console.error(`✖ ${point}/${name} no pasa el validador, queda afuera`);
          continue;
        }
        runs.push(await runRecipe(r, cases, asker));
      }
      const { rows, changed, missing } = assignPools(point, all, labels, truth, runs, { refresh: f.has("refresh") });
      const count = POOLS.map((k) => `${k} ${rows.filter((r) => r.pool === k).length}`).join(" · ");
      console.log(`${point.padEnd(15)} ${count} · ${changed} clasificados o cambiados · ${runs.length} recetas${missing > 0 ? ` · ${missing} sin clasificar (faltan respuestas del modelo)` : ""}`);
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
    const pool = f.get("pool");
    if (pool !== undefined && !isPool(pool)) throw new Error(`--pool tiene que ser uno de: ${POOLS.join(", ")}`);
    const pools = loadPools(point);
    const source = f.get("source") ?? "all";
    if (!["real", "synthetic", "all"].includes(source)) throw new Error("--source tiene que ser real, synthetic o all");
    const folderFilter = f.get("folder")?.split(",");
    const cases = all.filter(
      (c) => (source === "all" || c.source === source) && (folderFilter === undefined || folderFilter.includes(folderOf(c))) && (split === "all" || splitOf(c) === split) && (set === undefined || tiers.get(c.id)?.tier === set) && (pool === undefined || poolOf(pools, c) === pool),
    );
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
    const report = renderReport({ point, runs, truth, split: [folderFilter?.join("+") ?? (source === "all" ? "real+synthetic" : source), set, pool, split].filter(Boolean).join(" · "), useProposals, model, sourceOf });
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    const file = join(RESULTS_DIR, `${stamp}_${point}_${folderFilter?.join("+") ?? source}_${set ? `${set}_` : ""}${pool ? `${pool}_` : ""}${split}.md`);
    writeText(file, report);
    console.log(`\n${report}\n\nReporte: ${file}`);
    return;
  }

  if (cmd === "summary") {
    const points = (f.get("point")?.split(",") ?? Object.keys(POINTS)).map((p) => {
      if (!isPointId(p)) throw new Error(`--point: '${p}' no es una etapa (${Object.keys(POINTS).join(", ")})`);
      return p;
    });
    const folderFilter = f.get("folder")?.split(",");
    const split = f.get("split");
    const poolFlag = f.get("pool");
    if (poolFlag !== undefined && poolFlag !== "all" && !isPool(poolFlag)) throw new Error(`--pool tiene que ser ${POOLS.join(", ")} o all`);
    const model = f.get("model") ?? DEFAULT_DECISION_MODEL;
    const asker = decisionAsker({ url: f.get("url") ?? DEFAULT_DECISION_URL, model, timeoutMs: TIMEOUT_DECISION });
    const summaries = [];
    for (const point of points) {
      const labels = loadLabels(point);
      const truth = (c: Case) => truthOf(c, labels, false);
      const all = loadCases(point);
      const cases = all.filter((c) => truth(c) !== null && (folderFilter === undefined || folderFilter.includes(folderOf(c))) && (split === undefined || splitOf(c) === split));
      if (cases.length === 0) continue;
      const runs: Run[] = [];
      for (const name of recipeNames(point)) {
        const r = await loadRecipe(point, name);
        const problems = validateRecipe(r, all);
        if (problems.length > 0) {
          console.error(`✖ ${point}/${name} no pasa el validador, queda afuera: ${problems[0]}`);
          continue;
        }
        const progress = process.stdout.isTTY ? (n: number) => process.stdout.write(`\r${point}/${name}: ${n}/${cases.length}   `) : undefined;
        runs.push(await runRecipe(r, cases, asker, progress));
      }
      if (process.stdout.isTTY) process.stdout.write("\r\x1b[K");
      // Con pools hechos: por defecto, las columnas miden foco y `hold` es la columna de control. Sin pools, todos los casos como antes.
      const pools = loadPools(point);
      const pool = poolFlag ?? (pools.size > 0 ? "foco" : "all");
      const s = summarizePoint(point, runs, truth, pool === "all" ? {} : { scope: (c) => poolOf(pools, c) === pool, ...(pool === "foco" ? { hold: (c) => poolOf(pools, c) === "hold" } : {}) });
      const errors = runs.reduce((t, r) => t + r.rows.filter((x) => x.error !== null).length, 0);
      console.log(`${point.padEnd(15)} ${cases.length} casos · ${runs.length} recetas · mejor por dev: ${s.best ?? "—"}${errors > 0 ? ` · ${errors} consultas fallaron` : ""}`);
      summaries.push(s);
    }
    const filter = [folderFilter?.join("+") ?? "todas las carpetas", split ?? "dev+holdout", `conjunto ${poolFlag ?? "foco si hay pools"}`].join(" · ");
    const report = renderSummary(summaries, { model, filter });
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    const file = join(RESULTS_DIR, `${stamp}_summary${f.has("point") ? `_${points.join("+")}` : ""}${folderFilter ? `_${folderFilter.join("+")}` : ""}${split ? `_${split}` : ""}.md`);
    writeText(file, report);
    console.log(`\n${report.split("\n## Todas las variantes")[0]}\nResumen completo (todas las variantes): ${file}`);
    return;
  }

  throw new Error(`Comando desconocido: ${cmd}. Usá extract, list, label, check, synth, tiers, pools, coverage, live, run o summary.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
