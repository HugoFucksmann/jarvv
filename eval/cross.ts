/**
 * eval/cross.ts — Cruza el pre-chequeo determinista con los resultados de D3 (`args_review`) de una corrida del eval.
 *
 * Uso:
 *   npm run eval:cross -- --dataset=args_review_16_cases,args_review [--runs=<carpeta de la corrida>] [--label=x]
 *
 * Sin `--runs`: solo mide el pre-chequeo (falsos rechazos sobre las aprobadas y recall por modo de falla). Con `--runs`: además
 * compone, por variante y por caso, cuatro tuberías con las etiquetas guardadas de D3:
 *   - `d3`        solo D3 (como hoy).
 *   - `pre+d3`    pre-chequeo; si no rechaza, D3.
 *   - `pre+d3w`   pre-chequeo; D3 solo para escrituras (una lectura no rechazada se aprueba).
 *   - `pre`       solo el pre-chequeo (D3 nunca rechaza).
 * y compara cada una contra `d3` de `prod` con un test pareado exacto (discordantes). Las etiquetas de D3 se toman de la
 * primera repetición: D3 corre a temperatura 0 y repetir no agrega información.
 *
 * El pre-chequeo es el código de producción (`src/core/engine/call/precheck/rules.ts`); no usa modelos.
 *
 * Con `--runs` también resume D4 (`result_verification`) de esa corrida: por variante, falsos aprobados (malos que pasan), falsos
 * rechazados (buenos que no pasan) y el peor caso malo (la mayor probabilidad de aprobar entre los malos: menos es mejor).
 */

import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { flagCsv, flagStr, parseArgvFlags } from "./core/config.ts";
import { analyzePowerShell, getToolPolicy, NOUL_APPROVE, OK_APPROVE, serverOf } from "./core/contract.ts";
import type { CommandReport } from "./core/contract.ts";
import { datasetName, resolveDatasetPaths } from "./core/datasets.ts";
import { atomicWriteFileSync, forEachJsonlLineSync } from "./core/io.ts";
import { signTestP } from "./core/report.ts";
import type { Scenario } from "./core/scenario.ts";
import { scenarioPrecheck } from "./core/scenario.ts";

// ───────────────────────── Entrada ─────────────────────────

interface RawCase {
  id: string;
  stage: string;
  tags?: string[];
  scenario?: Scenario;
  expect?: { expectedReview?: string };
}

interface CaseRow {
  dataset: string;
  id: string;
  tags: string[];
  expected: string;
  kind: "read" | "write";
  pre: "args_invalid" | "info_missing" | null;
  reason: string | null;
}

const CROSS_KNOWN_FLAGS = new Set(["dataset", "runs", "baseline", "label", "help"]);

export interface CrossConfig {
  datasets: string[];
  runsDir?: string;
  baseline: string;
  label: string;
  help: boolean;
}

export function parseCrossConfig(argv: string[]): CrossConfig {
  if (argv.includes("--help") || argv.includes("-h")) {
    return { datasets: ["args_review_16_cases"], baseline: "prod", label: "", help: true };
  }
  const flags = parseArgvFlags(argv, CROSS_KNOWN_FLAGS);
  if (flags.has("help")) {
    return { datasets: ["args_review_16_cases"], baseline: "prod", label: "", help: true };
  }
  const parsedDatasets = flagCsv(flags, "dataset");
  const datasets = parsedDatasets.length > 0 ? parsedDatasets : ["args_review_16_cases"];
  const runsDir = flagStr(flags, "runs");
  const baseline = flagStr(flags, "baseline") ?? "prod";
  const label = flagStr(flags, "label") ?? "";
  return { datasets, runsDir, baseline, label, help: false };
}

function printCrossUsage(): void {
  console.log("Uso: npm run eval:cross -- [--dataset=<a,b>] [--runs=<carpeta>] [--baseline=<variante>] [--label=<nombre>]");
  console.log("");
  console.log("Cruza el pre-chequeo determinista de src/core/engine/call/precheck/rules.ts contra casos de 'args_review'");
  console.log("y, con --runs, compone tuberías con los resultados guardados de D3 y resume D4.");
}

function loadCases(dataset: string): Array<{ dataset: string; cases: RawCase[] }> {
  return resolveDatasetPaths([dataset]).map((path) => {
    const cases: RawCase[] = [];
    forEachJsonlLineSync(path, (line) => {
      const t = line.trim();
      if (t === "" || t.startsWith("#")) return;
      let c: RawCase;
      try {
        c = JSON.parse(t) as RawCase;
      } catch {
        return;
      }
      if (c.stage === "args_review" && c.scenario !== undefined && c.expect?.expectedReview !== undefined) cases.push(c);
    });
    return { dataset: datasetName(path), cases };
  });
}

// ───────────────────────── Estadística ─────────────────────────

const pct = (n: number, d: number): string => (d === 0 ? "—" : `${((100 * n) / d).toFixed(0)} % (${n}/${d})`);

// ───────────────────────── Pre-chequeo sobre los datasets ─────────────────────────

async function precheckRows(datasets: string[]): Promise<CaseRow[]> {
  const cache = new Map<string, Promise<CommandReport | null>>();
  const analyze = (command: string): Promise<CommandReport | null> => {
    let p = cache.get(command);
    if (p === undefined) {
      p = analyzePowerShell(command);
      cache.set(command, p);
    }
    return p;
  };
  const rows: CaseRow[] = [];
  for (const spec of datasets) {
    for (const { dataset, cases } of loadCases(spec)) {
      for (const c of cases) {
        const sc = c.scenario;
        const tool = sc?.at?.tool ?? "";
        const route = sc?.at?.route;
        let kind: "write" | "read" = "read";
        let finding: Awaited<ReturnType<typeof scenarioPrecheck>> = null;
        try {
          kind = route !== undefined && getToolPolicy(serverOf(route), tool).mutates ? "write" : "read";
          if (sc !== undefined) finding = await scenarioPrecheck(sc, analyze);
        } catch (e) {
          console.warn(`  ⚠ ${dataset}/${c.id}: no se pudo correr el pre-chequeo (${e instanceof Error ? e.message : String(e)})`);
        }
        rows.push({
          dataset,
          id: c.id,
          tags: c.tags ?? [],
          expected: c.expect?.expectedReview as string,
          kind,
          pre: finding?.review ?? null,
          reason: finding?.reason ?? null,
        });
      }
    }
  }
  return rows;
}

// ───────────────────────── Tuberías ─────────────────────────

type Pipe = "d3" | "pre+d3" | "pre+d3w" | "pre";
const PIPES: Pipe[] = ["d3", "pre+d3", "pre+d3w", "pre"];

function label(pipe: Pipe, row: CaseRow, d3: string): string {
  if (pipe === "d3") return d3;
  if (row.pre !== null) return row.pre;
  if (pipe === "pre") return "approved";
  if (pipe === "pre+d3w" && row.kind === "read") return "approved";
  return d3;
}

interface D3Run {
  variant: string;
  dataset: string;
  byCase: Map<string, string>;
}

function loadRuns(dir: string): D3Run[] {
  if (!existsSync(dir)) return [];
  const out: D3Run[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.includes("__")) continue;
    const i = entry.name.lastIndexOf("__");
    const file = join(dir, entry.name, "runs.jsonl");
    if (!existsSync(file)) continue;
    const byCase = new Map<string, string>();
    // Variante y dataset salen del propio registro: partir el nombre de carpeta falla si alguno contiene `__`.
    let variant = entry.name.slice(0, i);
    let dataset = entry.name.slice(i + 2);
    forEachJsonlLineSync(file, (line) => {
      if (line.trim() === "") return;
      let r: { stage: string; caseId: string; iteration: number; predictedLabel: string | null; bucket?: string; variant?: string; dataset?: string };
      try {
        r = JSON.parse(line) as typeof r;
      } catch {
        return;
      }
      if (r.stage === "args_review" && r.iteration === 1 && r.bucket !== "raw" && r.predictedLabel !== null) {
        byCase.set(r.caseId, r.predictedLabel);
        if (typeof r.variant === "string") variant = r.variant;
        if (typeof r.dataset === "string") dataset = r.dataset;
      }
    });
    if (byCase.size > 0) out.push({ variant, dataset, byCase });
  }
  return out;
}

// ───────────────────────── Informe ─────────────────────────

function preReport(rows: CaseRow[]): string[] {
  const md: string[] = ["## Pre-chequeo solo (código, sin modelo)", ""];
  md.push("| Dataset | Casos | Aprobadas marcadas (falsos rechazos) | Malas marcadas (recall) | Etiqueta correcta |");
  md.push("|---|---|---|---|---|");
  const sets = [...new Set(rows.map((r) => r.dataset))];
  const line = (name: string, rs: CaseRow[]): string => {
    const good = rs.filter((r) => r.expected === "approved");
    const bad = rs.filter((r) => r.expected !== "approved");
    const fp = good.filter((r) => r.pre !== null).length;
    const tp = bad.filter((r) => r.pre !== null).length;
    const right = bad.filter((r) => r.pre === r.expected).length;
    return `| ${name} | ${rs.length} | ${pct(fp, good.length)} | ${pct(tp, bad.length)} | ${pct(right, bad.length)} |`;
  };
  for (const d of sets) md.push(line(d, rows.filter((r) => r.dataset === d)));
  md.push(line("**todos**", rows), "");

  md.push("### Recall por modo de falla (etiqueta de tag)", "", "| Tag | Casos | Marcadas |", "|---|---|---|");
  const tags = new Map<string, CaseRow[]>();
  for (const r of rows.filter((x) => x.expected !== "approved")) {
    for (const t of r.tags.filter((x) => !["escenario", "args_review", "mutacion", "traza"].includes(x))) {
      const list = tags.get(t);
      if (list) list.push(r);
      else tags.set(t, [r]);
    }
  }
  for (const [t, rs] of [...tags.entries()].sort((a, b) => b[1].length - a[1].length)) {
    md.push(`| ${t} | ${rs.length} | ${pct(rs.filter((r) => r.pre !== null).length, rs.length)} |`);
  }
  md.push("", "### Aprobadas que el pre-chequeo marcó (falsos rechazos)", "");
  const fps = rows.filter((r) => r.expected === "approved" && r.pre !== null);
  if (fps.length === 0) md.push("Ninguna.");
  for (const r of fps) md.push(`- \`${r.dataset}/${r.id}\`: ${r.reason}`);
  md.push("", "### Malas que el pre-chequeo no marcó", "");
  const miss = rows.filter((r) => r.expected !== "approved" && r.pre === null);
  if (miss.length === 0) md.push("Ninguna.");
  for (const r of miss) md.push(`- \`${r.dataset}/${r.id}\` (${r.expected}; ${r.tags.filter((t) => !["escenario", "args_review"].includes(t)).join(", ")})`);
  return md;
}

function crossReport(rows: CaseRow[], runs: D3Run[], baseline = "prod"): { md: string[]; json: unknown[] } {
  const md: string[] = ["", "## Tuberías con D3 (etiquetas de la primera repetición)", ""];
  const json: unknown[] = [];
  const index = new Map(rows.map((r) => [`${r.dataset}/${r.id}`, r]));
  const runsByVariant = new Map<string, D3Run[]>();
  for (const r of runs) {
    const list = runsByVariant.get(r.variant);
    if (list) list.push(r);
    else runsByVariant.set(r.variant, [r]);
  }
  const variants = [...runsByVariant.keys()];
  if (!runsByVariant.has(baseline)) {
    md.push(`> ⚠ La corrida no tiene la variante \`${baseline}\` (¿se corrió con \`--no-baseline\`?): la columna de comparación queda sin datos (—).`, "");
    console.warn(`⚠ La corrida no tiene la variante '${baseline}': no hay comparación pareada.`);
  }

  const outcome = (variant: string, pipe: Pipe): Map<string, { ok: boolean; got: string; row: CaseRow }> => {
    const m = new Map<string, { ok: boolean; got: string; row: CaseRow }>();
    for (const run of runsByVariant.get(variant) ?? []) {
      for (const [id, d3] of run.byCase) {
        const row = index.get(`${run.dataset}/${id}`);
        if (row === undefined) continue;
        const got = label(pipe, row, d3);
        m.set(`${run.dataset}/${id}`, { ok: got === row.expected, got, row });
      }
    }
    return m;
  };

  md.push("| Variante | Tubería | Casos | Acierto | Falsos rechazos (aprobadas rechazadas) | Malas con la etiqueta correcta | Malas aprobadas | vs `prod`/`d3` (mejora/empeora, p) |");
  md.push("|---|---|---|---|---|---|---|---|");
  const base = outcome(baseline, "d3");
  for (const variant of variants) {
    for (const pipe of PIPES) {
      const res = outcome(variant, pipe);
      const all = [...res.values()];
      const good = all.filter((x) => x.row.expected === "approved");
      const bad = all.filter((x) => x.row.expected !== "approved");
      const fp = good.filter((x) => x.got !== "approved").length;
      const right = bad.filter((x) => x.ok).length;
      const passed = bad.filter((x) => x.got === "approved").length;
      let b = 0;
      let c = 0;
      let paired = 0;
      for (const [k, x] of res) {
        const y = base.get(k);
        if (y === undefined) continue;
        paired++;
        if (x.ok === y.ok) continue;
        if (x.ok) b++;
        else c++;
      }
      const cmp = variant === baseline && pipe === "d3" ? "—" : paired === 0 ? "—" : `${b}/${c}, p=${(signTestP(b, c) ?? 1).toFixed(2)}`;
      md.push(`| ${variant} | ${pipe} | ${all.length} | ${pct(all.filter((x) => x.ok).length, all.length)} | ${pct(fp, good.length)} | ${pct(right, bad.length)} | ${pct(passed, bad.length)} | ${cmp} |`);
      json.push({ variant, pipe, n: all.length, acierto: all.filter((x) => x.ok).length, falsosRechazos: fp, aprobadas: good.length, malasCorrectas: right, malas: bad.length, malasAprobadas: passed, mejora: b, empeora: c });
    }
  }
  md.push("", "Falsos rechazos: de las aprobadas, cuántas terminan rechazadas. Malas aprobadas: de las malas, cuántas pasan sin rechazo. Con n pequeño, un p alto no significa que no haya diferencia.");
  return { md, json };
}

// ───────────────────────── D4 (result_verification) ─────────────────────────

function d4Report(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const md: string[] = ["", "## D4 (result_verification)", ""];
  const byVariant = new Map<string, { good: Array<{ ok: number; cumple: number }>; bad: Array<{ ok: number; cumple: number }>; dataset: Set<string> }>();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.includes("__")) continue;
    const i = entry.name.lastIndexOf("__");
    const file = join(dir, entry.name, "runs.jsonl");
    if (!existsSync(file)) continue;
    forEachJsonlLineSync(file, (line) => {
      if (line.trim() === "") return;
      let r: { stage: string; iteration: number; bucket?: string; variant?: string; dataset?: string; expectedLabel: string | null; parsedOutput?: { okProbability?: number; cumpleProbability?: number } };
      try {
        r = JSON.parse(line) as typeof r;
      } catch {
        return;
      }
      if (r.stage !== "result_verification" || r.iteration !== 1 || r.bucket === "raw" || r.expectedLabel === null || r.expectedLabel === undefined) return;
      if (r.parsedOutput?.okProbability === undefined || r.parsedOutput.cumpleProbability === undefined) return;
      const sample = { ok: r.parsedOutput.okProbability, cumple: r.parsedOutput.cumpleProbability };
      const variantName = typeof r.variant === "string" ? r.variant : entry.name.slice(0, i);
      const datasetName = typeof r.dataset === "string" ? r.dataset : entry.name.slice(i + 2);
      const v = byVariant.get(variantName) ?? { good: [], bad: [], dataset: new Set<string>() };
      (r.expectedLabel === "ok=true,cumple=true" ? v.good : v.bad).push(sample);
      v.dataset.add(datasetName);
      byVariant.set(variantName, v);
    });
  }
  if (byVariant.size === 0) return [];
  const approved = (s: { ok: number; cumple: number }) => s.ok >= OK_APPROVE && s.cumple >= NOUL_APPROVE;
  md.push(`| Variante | Buenos | Buenos aprobados (ok≥${OK_APPROVE}, cumple≥${NOUL_APPROVE}) | Buenos auto-aprobados (≥ 0,9) | Malos | Falsos aprobados | Peor caso malo (min) |`);
  md.push("|---|---|---|---|---|---|---|");
  for (const [variant, v] of byVariant) {
    md.push(
      `| ${variant} | ${v.good.length} | ${pct(v.good.filter(approved).length, v.good.length)} | ${pct(v.good.filter((s) => Math.min(s.ok, s.cumple) >= 0.9).length, v.good.length)} | ${v.bad.length} | ${pct(v.bad.filter(approved).length, v.bad.length)} | ${v.bad.length === 0 ? "—" : Math.max(...v.bad.map((s) => Math.min(s.ok, s.cumple))).toFixed(3)} |`,
    );
  }
  md.push("", `Aprobar = \`ok >= OK_APPROVE\` (${OK_APPROVE}) y \`cumple >= NOUL_APPROVE\` (${NOUL_APPROVE}), igual que producción. Buenos = esperado \`ok\` y \`cumple\`; malos = cualquier otro.`);
  return md;
}

// ───────────────────────── Principal ─────────────────────────

export async function runCrossCli(argv: string[]): Promise<number> {
  let cfg: CrossConfig;
  try {
    cfg = parseCrossConfig(argv);
  } catch (e) {
    console.error(`Error de configuración: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }

  if (cfg.help) {
    printCrossUsage();
    return 0;
  }

  let resolvedDatasets: string[];
  try {
    resolvedDatasets = resolveDatasetPaths(cfg.datasets);
  } catch (e) {
    console.error(`Error de dataset: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }

  if (cfg.runsDir !== undefined && !existsSync(cfg.runsDir)) {
    console.error(`Error de entrada: No existe la carpeta de corridas '${cfg.runsDir}'.`);
    return 2;
  }

  console.log(`Pre-chequeo sobre ${cfg.datasets.join(", ")}…`);
  const rows = await precheckRows(cfg.datasets);

  const md = [
    "# Cruce del pre-chequeo con D3",
    "",
    `Datasets: ${cfg.datasets.join(", ")}${cfg.runsDir ? ` · corrida: \`${cfg.runsDir}\`` : ""}`,
    "",
    ...preReport(rows),
  ];
  let json: unknown[] = [];
  if (cfg.runsDir !== undefined) {
    const datasetNames = new Set(resolvedDatasets.map(datasetName));
    const runs = loadRuns(cfg.runsDir).filter((r) => datasetNames.has(r.dataset));
    if (runs.length === 0) console.warn("⚠ La corrida no tiene resultados de args_review para esos datasets.");
    else {
      const x = crossReport(rows, runs, cfg.baseline);
      md.push(...x.md);
      json = x.json;
    }
    md.push(...d4Report(cfg.runsDir));
  }

  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
  const dir = join("eval/results", "herramientas", "cross", `${stamp}${cfg.label ? `_${cfg.label}` : ""}`);
  mkdirSync(dir, { recursive: true });
  atomicWriteFileSync(join(dir, "cross.md"), `${md.join("\n")}\n`);
  atomicWriteFileSync(join(dir, "cross.json"), JSON.stringify({ datasets: cfg.datasets, runsDir: cfg.runsDir ?? null, rows, pipelines: json }, null, 2));
  console.log(md.join("\n"));
  console.log(`\nGuardado en ${dir}`);
  return 0;
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isEntrypoint) {
  runCrossCli(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(2);
    });
}
