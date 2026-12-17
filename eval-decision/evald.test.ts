/** Eval de Decisión con casos reales (doc 10): contrato por punto atado al motor, extractor, validador de recetas, métricas y barrido de umbrales. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { reviewOutcome } from "../src/core/engine/call/verify.ts";
import { judge } from "../src/core/decisionPoints.ts";
import { firstQueryKind } from "../src/core/types/firstQuery.ts";
import { casesOfTrace } from "./extract.ts";
import { POINTS, prodOutcome } from "./points.ts";
import { normalize, noul, noulQ, prodRecipe, validateRecipe, withCriteria, withInstructions } from "./recipe.ts";
import { metricsOf, type Row, runRecipe, sweep } from "./runner.ts";
import type { Answers, Case, Questions, Recipe } from "./types.ts";

const ROUTE_Q = (failed = false): Questions => ({
  route: {
    type: "choice",
    instructions: "Where should this step run?",
    criteria: { files_read: "Files to read.", web: `Online info.${failed ? " [the last attempt on this route failed]" : ""}` },
  },
});

function routeCase(id: string, probs: Record<string, number>, extra: Partial<Case> = {}): Case {
  return {
    id,
    point: "route",
    state: `Current step: ${id}`,
    options: ["files_read", "web"],
    failed: [],
    captured: ROUTE_Q(),
    prod: { answers: { route: { type: "choice", choice: "web", probabilities: probs } } },
    origin: { trace: "t", seq: 1, at: 0, taskId: "task_x" },
    proposal: null,
    ...extra,
  };
}

function binaryCase(point: Case["point"], key: string, p: number, id = `${point}-x`): Case {
  return {
    id,
    point,
    state: "s",
    options: POINTS[point].labels(null as never),
    failed: [],
    captured: { [key]: { type: "noul", instructions: "q" } },
    prod: { answers: { [key]: { type: "noul", noul: p } } },
    origin: { trace: "t", seq: 1, at: 0, taskId: "task_x" },
    proposal: null,
  };
}

test("contrato: D0, D3 y los puntos sí/no deciden igual que el motor con los umbrales de hoy", () => {
  for (const chat of [0.1, 0.55, 0.69, 0.7, 0.95]) {
    for (const multi of [0.2, 0.5, 0.8]) {
      const c: Case = {
        ...binaryCase("first_query", "multi", multi),
        options: ["chat", "single", "multi"],
        prod: { answers: { kind: { type: "choice", choice: "chat", probabilities: { chat, single: 1 - chat, multi: 0 } }, multi: { type: "noul", noul: multi } } },
      };
      assert.equal(prodOutcome(c), firstQueryKind(chat, multi), `chat ${chat}, multi ${multi}`);
    }
  }
  // D3 en modo automático: toda revisión es estricta (review_sensitive); una escritura reversible se aprueba en la zona de duda.
  for (const approved of [0.3, 0.45, 0.59, 0.6, 0.64, 0.65, 0.9])
    for (const reversible of [false, true]) {
      const probabilities = { approved, args_invalid: (1 - approved) * 0.3, info_missing: (1 - approved) * 0.7 };
      const c: Case = { ...binaryCase("review", "review", 0), captured: {}, prod: { answers: { review: { type: "choice", choice: "approved", probabilities } } }, flags: { reversible } };
      assert.equal(prodOutcome(c), reviewOutcome({ review: "approved", probabilities }, true, reversible), `approved ${approved} reversible ${reversible}`);
    }
  for (const p of [0.1, 0.29, 0.3, 0.8]) assert.equal(prodOutcome(binaryCase("continuation", "follow", p)) === "follow", judge("continuation", p).accepted);
  assert.equal(prodOutcome(binaryCase("completion", "request_complete", 0.5)), "escalate", "D5 en la zona de duda escala");
  assert.equal(prodOutcome(binaryCase("completion", "request_complete", 0.1)), "incomplete");
});

test("contrato: D4 sin la pregunta `ok` (el código ya la respondió) decide solo con `cumple`", () => {
  const c: Case = { ...binaryCase("verify", "cumple", 0.9), options: ["approved", "no_usable_data", "not_accomplished"] };
  assert.equal(prodOutcome(c), "approved");
  const both: Case = {
    ...c,
    captured: { ok: { type: "noul", instructions: "q" }, cumple: { type: "noul", instructions: "q" } },
    prod: { answers: { ok: { type: "noul", noul: 0.05 }, cumple: { type: "noul", noul: 0.9 } } },
  };
  assert.equal(prodOutcome(both), "no_usable_data");
});

test("extractor: un caso por estado y opciones, marca de «falló», propuesta de la llamada siguiente y nada de etapas generativas", () => {
  const model = (seq: number, failed: boolean, call: string) => ({
    seq,
    stage: "route",
    startedAt: seq,
    input: JSON.stringify({ state: "Current step: leer", questions: ROUTE_Q(failed) }),
    output: JSON.stringify({ answers: { route: { type: "choice", choice: "files_read", probabilities: { files_read: 0.8, web: 0.2 } } } }),
    link: { call },
  });
  const cases = casesOfTrace(
    {
      taskId: "task_1",
      models: [model(1, false, "c1"), model(2, true, "c2"), { seq: 3, stage: "final", startedAt: 3, input: "x", output: "y", link: null }],
      snapshot: {
        calls: [
          { id: "c1", route: "files_read", tool: "read_file", status: "ok", verdict: "approved" },
          { id: "c2", route: "files_read", tool: "read_file", status: "tool_error", verdict: "rejected" },
        ],
      },
    },
    "traza",
  );
  assert.equal(cases.length, 2);
  assert.notEqual(cases[0].id, cases[1].id, "la marca de «falló» cambia el caso");
  assert.deepEqual(cases[1].failed, ["web"]);
  assert.equal(cases[0].proposal?.label, "files_read");
  assert.equal(cases[1].proposal?.label, null, "la llamada falló: solo pista");
});

test("recetas: prod y los cambios de texto son válidos; una receta que pierde una señal o cambia opciones sin combine, no", () => {
  const cases = [routeCase("a", { files_read: 0.9, web: 0.1 }), routeCase("b", { files_read: 0.2, web: 0.8 }, { failed: ["web"], captured: ROUTE_Q(true) })];
  assert.deepEqual(validateRecipe(prodRecipe("route"), cases), []);
  const text: Recipe = { point: "route", name: "t", about: "", questions: (c) => withCriteria(c, "route", { web: "Internet." }, withInstructions(c, "route", "Otra.")) };
  assert.deepEqual(validateRecipe(text, cases), []);
  assert.equal((text.questions(cases[1]).route as { criteria: Record<string, string> }).criteria.web, "Internet. [the last attempt on this route failed]", "conserva la marca");

  const dropsOption: Recipe = { point: "route", name: "x", about: "", questions: () => ({ route: { type: "choice", instructions: "q", criteria: { files_read: "a", terminal: "b" } } }) };
  assert.match(validateRecipe(dropsOption, cases).join("\n"), /mismas opciones/);
  const missingSignal: Recipe = { point: "route", name: "y", about: "", questions: () => ({ q: noulQ("¿web?") }), combine: (a) => ({ web: noul(a, "q") }) };
  assert.match(validateRecipe(missingSignal, cases).join("\n"), /señal 'files_read'/);
  const ok: Recipe = { ...missingSignal, combine: (a) => normalize({ web: noul(a, "q"), files_read: 1 - noul(a, "q") }) };
  assert.deepEqual(validateRecipe(ok, cases), []);
  assert.match(validateRecipe({ ...prodRecipe("continuation"), zones: { follow: { accept: 0.2, reject: 0.6 } } }, [binaryCase("continuation", "follow", 0.5)]).join(), /zona 'follow' inválida/);
});

test("métricas: el costo de cada error sale de decisionPoints (charla falsa = alto) y la duda cuenta aparte", () => {
  const p = POINTS.first_query;
  const row = (want: string, got: string): Row => ({ c: { ...binaryCase("first_query", "multi", 0, want + got) }, signals: {}, outcome: got, error: null, ms: 10, tokens: 5, cached: false });
  const rows = [row("single", "chat"), row("chat", "single"), row("multi", "single"), row("single", "single")];
  const truth = (c: Case) => [c.id.startsWith("single") ? "single" : c.id.startsWith("chat") ? "chat" : "multi"];
  const m = metricsOf(p, rows, truth);
  assert.equal(m.right, 1);
  assert.equal(m.wrong, 3);
  assert.equal(m.cost, 3 + 1 + 1, "charla falsa 3, charla perdida 1, varias perdida 1");
  assert.equal(m.perLabel.single.chosen, 3);
  assert.equal(m.perLabel.single.chosenRight, 1);

  const d = metricsOf(POINTS.completion, [{ ...rows[0], c: binaryCase("completion", "request_complete", 0.5), outcome: "escalate" }], () => ["complete"]);
  assert.equal(d.doubt, 1);
  assert.equal(d.cost, 0.5);
});

test("corrida y barrido: la receta llama una vez por caso, decide con sus zonas y el barrido encuentra el corte que separa", async () => {
  const cases = [0.2, 0.35, 0.45, 0.8, 0.9].map((p, i) => binaryCase("continuation", "follow", p, `continuation-${i}`));
  const truth = (c: Case) => [Number(c.id.split("-")[1]) >= 3 ? "follow" : "new"];
  let calls = 0;
  const asker = {
    model: "fake",
    async ask(state: string, _q: Questions) {
      calls++;
      void state;
      return { ok: true as const, answers: {} as Answers, cached: false, ms: 1, tokens: 1 };
    },
  };
  // Las señales salen de la captura: la receta reusa las respuestas de prod de cada caso.
  const replay: Recipe = { ...prodRecipe("continuation"), combine: (_a, c) => ({ follow: noul(c.prod.answers, "follow") }) };
  const run = await runRecipe(replay, cases, asker);
  assert.equal(calls, 5);
  const m = metricsOf(POINTS.continuation, run.rows, truth);
  assert.equal(m.wrong, 2, "con el corte de hoy (0,3) 0,35 y 0,45 salen «follow»");
  const [s] = sweep(POINTS.continuation, run, truth);
  assert.equal(s.best.cost, 0);
  assert.ok(s.best.accept > 0.45 && s.best.accept <= 0.8, `corte ${s.best.accept}`);
});

test("conjuntos: regresión con margen, difícil cerca del corte, falla si se equivoca; congelados hasta que cambie la etiqueta o se pida reclasificar", async () => {
  const { assignTiers, tierOf } = await import("./tiers.ts");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const label = (id: string, l: string, at = "t1") => ({ id, label: l, source: "claude" as const, at });

  const route = routeCase("r", { files_read: 0.95, web: 0.05 });
  assert.equal(tierOf(route, label("r", "files_read"), { files_read: 0.95, web: 0.05 })?.tier, "regresion");
  assert.equal(tierOf(route, label("r", "files_read"), { files_read: 0.7, web: 0.3 })?.tier, "dificil");
  assert.equal(tierOf(route, label("r", "web"), { files_read: 0.7, web: 0.3 })?.tier, "falla");
  assert.equal(tierOf(route, { ...label("r", "web"), label: null, ambiguous: true }, { files_read: 1, web: 0 }), null, "ambiguo no entra");
  assert.equal(tierOf(route, { ...label("r", "web"), source: "proposal" }, { files_read: 0, web: 1 }), null, "propuesta sin confirmar no entra");

  const cont = binaryCase("continuation", "follow", 0);
  assert.equal(tierOf(cont, label("x", "new"), { follow: 0.05 })?.tier, "regresion", "0,25 por debajo del corte 0,3");
  assert.equal(tierOf(cont, label("x", "new"), { follow: 0.2 })?.tier, "dificil");
  assert.equal(tierOf(cont, label("x", "follow"), { follow: 0.2 })?.tier, "falla");

  const dir = mkdtempSync(join(tmpdir(), "evald-tiers-"));
  try {
    const cases = [routeCase("a", {}), routeCase("b", {})];
    let p: Record<string, number> = { files_read: 0.95, web: 0.05 };
    const signalsOf = () => p;
    const labels = new Map([["a", label("a", "files_read")], ["b", label("b", "web")]]);
    const first = assignTiers("route", cases, labels, signalsOf, { refresh: false, from: "captura", dir });
    assert.deepEqual(first.rows.map((r) => r.tier), ["regresion", "falla"]);
    p = { files_read: 0.1, web: 0.9 }; // una variante promovida: ahora acierta b y falla a
    const kept = assignTiers("route", cases, labels, signalsOf, { refresh: false, from: "captura", dir });
    assert.deepEqual(kept.rows.map((r) => r.tier), ["regresion", "falla"], "congelado: no se mueve solo");
    labels.set("a", label("a", "files_read", "t2"));
    const relabeled = assignTiers("route", cases, labels, signalsOf, { refresh: false, from: "captura", dir });
    assert.deepEqual(relabeled.rows.map((r) => r.tier), ["falla", "falla"], "la etiqueta cambió: se reclasifica ese caso");
    const refreshed = assignTiers("route", cases, labels, signalsOf, { refresh: true, from: "v2", dir });
    assert.deepEqual(refreshed.rows.map((r) => r.tier), ["falla", "regresion"]);
    assert.equal(refreshed.rows[1].from, "v2");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("item_kind y read_relevance: una pregunta por elemento es un caso, con la clave del punto, y deciden como el motor", async () => {
  const { accepts } = await import("../src/core/decisionPoints.ts");
  const kindQ = (part: string) => ({ type: "choice", instructions: `PART: "${part}"`, criteria: { gather: "Find.", act: "Do." } });
  const cases = casesOfTrace(
    {
      taskId: "task_1",
      models: [
        {
          seq: 1,
          stage: "item_kind",
          startedAt: 1,
          input: JSON.stringify({ state: "REQUEST: x", questions: { k0: kindQ("buscar"), k1: kindQ("guardar") } }),
          output: JSON.stringify({ answers: { k0: { type: "choice", choice: "gather", probabilities: { gather: 0.9, act: 0.1 } }, k1: { type: "choice", choice: "act", probabilities: { gather: 0.3, act: 0.7 } } } }),
          link: null,
        },
        {
          seq: 2,
          stage: "reads",
          startedAt: 2,
          input: JSON.stringify({ state: "TASK: y", questions: { r0: { type: "noul", instructions: "READ a", criteria: { true: "s", false: "n" } } } }),
          output: JSON.stringify({ answers: { r0: { type: "noul", noul: 0.4 } } }),
          link: null,
        },
      ],
    },
    "traza",
  );
  assert.deepEqual(cases.map((c) => [c.point, Object.keys(c.captured)[0], prodOutcome(c)]), [
    ["item_kind", "kind", "gather"],
    ["item_kind", "kind", "act"],
    ["read_relevance", "relevant", "irrelevant"],
  ]);
  assert.notEqual(cases[0].id, cases[1].id, "mismo estado, otra pregunta: otro caso");
  for (const p of [0.3, 0.5, 0.7]) {
    assert.equal(POINTS.item_kind.decide({ kind: p }, POINTS.item_kind.zones, cases[0]), accepts("item_kind", p) ? "gather" : "act");
    assert.equal(POINTS.read_relevance.decide({ relevant: p }, POINTS.read_relevance.zones, cases[2]), accepts("read_relevance", p) ? "relevant" : "irrelevant");
  }
});

test("tool_switch, dependency e is_answer deciden como el motor", async () => {
  const { accepts, zoneOf } = await import("../src/core/decisionPoints.ts");
  const sw: Case = { ...routeCase("t", {}), point: "tool_switch", options: ["a", "b"], captured: {}, flags: { excluded: ["c"] } };
  for (const top of [0.3, 0.5, 0.7, 0.95]) {
    const s = POINTS.tool_switch.prodSignals({ selected_tool: { type: "choice", choice: "a", probabilities: { a: top, b: 1 - top - 0.01 } } }, sw);
    assert.equal(s.keep, Math.max(top, 1 - top - 0.01), "la señal es la probabilidad de la elegida");
    assert.equal(POINTS.tool_switch.decide(s, POINTS.tool_switch.zones, sw), accepts("tool_switch", s.keep) ? "keep" : "switch");
  }
  for (const p of [0.1, 0.35, 0.5, 0.65, 0.9]) {
    assert.equal(POINTS.dependency.decide({ needs: p }, POINTS.dependency.zones, sw), accepts("dependency", p) ? "dependent" : "independent");
    const zone = zoneOf("is_answer", p);
    assert.equal(POINTS.is_answer.decide({ answers: p }, POINTS.is_answer.zones, sw), zone === "accept" ? "answer" : zone === "band" ? "clarify" : "other");
  }
});

test("extracción: tool_switch sale de D2 cuando ROOT ya sacó herramientas que fallaron en el paso", () => {
  const q = { selected_tool: { type: "choice", instructions: "x", criteria: { find_files: "Find.", list_folder: "List." } } };
  const model = (seq: number, at: number) => ({
    seq,
    stage: "tool",
    step: "s1",
    startedAt: at,
    input: JSON.stringify({ state: "Step: leer\nRoute: files_read", questions: q }),
    output: JSON.stringify({ answers: { selected_tool: { type: "choice", choice: "find_files", probabilities: { find_files: 0.9, list_folder: 0.1 } } } }),
    link: null,
  });
  const calls = [{ id: "c1", stepId: "s1", at: 5, route: "files_read", tool: "read_file", status: "tool_error", verdict: "rejected" }];
  const before = casesOfTrace({ taskId: "t", models: [model(1, 1)], snapshot: { calls } }, "x");
  assert.deepEqual(before.map((c) => c.point), ["tool"], "antes del fallo no hay exclusión");
  const after = casesOfTrace({ taskId: "t", models: [model(2, 10)], snapshot: { calls } }, "x");
  assert.deepEqual(after.map((c) => c.point), ["tool", "tool_switch"]);
  assert.deepEqual(after[1].flags?.excluded, ["read_file"]);
  assert.equal(prodOutcome(after[1]), "keep");
});

test("synth: arma la consulta con el constructor de ROOT, reescribe los sintéticos y guarda la etiqueta", async () => {
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { synthPoint } = await import("./synth.ts");
  const { DECISION_PROMPTS } = await import("../src/core/models/prompts.ts");
  const { loadCases, loadLabels } = await import("./store.ts");
  const base = mkdtempSync(join(tmpdir(), "evald-synth-"));
  try {
    mkdirSync(join(base, "synthetic", "inputs"), { recursive: true });
    const rows = [
      { id: "a", split: "dev", label: "answer", input: { question: "¿Dónde lo guardo?", message: "en el escritorio" } },
      { id: "b", split: "holdout", label: "other", input: { question: "¿Dónde lo guardo?", message: "¿qué hora es?" } },
    ];
    writeFileSync(join(base, "synthetic", "inputs", "is_answer.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n"));
    let asked = 0;
    const ask = async () => ({ answers: { answers: { type: "noul" as const, noul: asked++ === 0 ? 0.9 : 0.1 } } });
    await synthPoint("is_answer", "synthetic", ask, base);
    const cases = loadCases("is_answer", base);
    assert.deepEqual(cases.map((c) => [c.id, c.split, c.source]), [["is_answer-s-a", "dev", "synthetic"], ["is_answer-s-b", "holdout", "synthetic"]]);
    assert.equal(cases[0].state, DECISION_PROMPTS.buildIsAnswer({ question: "¿Dónde lo guardo?", message: "en el escritorio" }).state);
    assert.deepEqual(cases.map(prodOutcome), ["answer", "other"]);
    assert.equal(loadLabels("is_answer", join(base, "labels")).get("is_answer-s-b")?.label, "other");
    await synthPoint("is_answer", "synthetic", ask, base);
    assert.equal(asked, 2, "sin cambios en el prompt no vuelve a preguntar");
    assert.equal(loadCases("is_answer", base).length, 2, "los sintéticos se reescriben, no se duplican");

    // Sin modelo: una entrada cuyo estado cambió conserva su caso anterior y una nueva se saltea; las demás siguen.
    const more = [{ ...rows[0], input: { ...rows[0].input, message: "en el escritorio, porfa" } }, rows[1], { id: "c", split: "dev", label: "other", input: { question: "¿Dónde?", message: "hola" } }];
    writeFileSync(join(base, "synthetic", "inputs", "is_answer.jsonl"), more.map((r) => JSON.stringify(r)).join("\n"));
    const down = async (): Promise<never> => {
      throw new Error("el modelo no respondió");
    };
    const res = await synthPoint("is_answer", "synthetic", down, base);
    assert.equal(res.skipped.length, 2);
    const after = loadCases("is_answer", base);
    assert.deepEqual(after.map((c) => c.id).sort(), ["is_answer-s-a", "is_answer-s-b"], "a se conserva como estaba, c queda para después");
    assert.equal(after.find((c) => c.id === "is_answer-s-a")?.state, cases[0].state);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("summary: carpetas extra como columna, mejor variante por dev", async () => {
  const { summarizePoint, renderSummary, columnsOf } = await import("./summary.ts");
  const base = { point: "continuation", state: "s", options: [], failed: [], captured: {}, prod: { answers: {} }, origin: { trace: "t", seq: 0, at: 0, taskId: "x" }, proposal: null };
  const mk = (id: string, folder: string, split: "dev" | "holdout") => ({ ...base, id, folder, split, source: folder === "real" ? "real" : "synthetic" }) as unknown as import("./types.ts").Case;
  const cases = [mk("a", "real", "dev"), mk("b", "GH", "dev"), mk("c", "GH", "holdout")];
  const row = (c: import("./types.ts").Case, outcome: string) => ({ c, signals: {}, outcome, error: null, ms: 0, tokens: 0, cached: true });
  const run = (name: string, outs: string[]) => ({ recipe: { point: "continuation", name, about: "", questions: () => ({}) }, zones: {}, rows: cases.map((c, i) => row(c, outs[i])) }) as unknown as import("./runner.ts").Run;
  const truth = () => ["follow"];
  const s = summarizePoint("continuation", [run("prod", ["follow", "new", "follow"]), run("v1", ["follow", "follow", "new"]), run("v2", ["new", "new", "follow"])], truth);
  assert.equal(s.best, "v1");
  const v1 = s.recipes.find((r) => r.name === "v1");
  assert.deepEqual([v1?.cells.dev.right, v1?.cells.dev.n, v1?.cells.GH.right, v1?.cells.GH.n, v1?.cells.holdout.right], [2, 2, 1, 2, 0]);
  assert.deepEqual(columnsOf(["GH", "synthetic", "real"]), ["total", "dev", "holdout", "real", "synthetic", "GH"]);
  const md = renderSummary([s], { model: "m", filter: "f" });
  assert.match(md, /\| GH \|/);
  assert.doesNotMatch(md, /no supera/);
});

test("pools: hold si aciertan todas las recetas, foco si alguna falla o duda; sin respuestas no se clasifica; congelado hasta que cambie la etiqueta", async () => {
  const { assignPools, classify, poolOf } = await import("./pools.ts");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const c = (id: string) => routeCase(id, {});
  const row = (cs: Case, outcome: string | null, error: string | null = null): Row => ({ c: cs, signals: {}, outcome, error, ms: 0, tokens: 0, cached: true });
  assert.equal(classify([{ recipe: "prod", row: row(c("a"), "web") }, { recipe: "v1", row: row(c("a"), "web") }], ["web"])?.pool, "hold");
  const foco = classify([{ recipe: "prod", row: row(c("a"), "web") }, { recipe: "v1", row: row(c("a"), "files_read") }], ["web"]);
  assert.deepEqual([foco?.pool, foco?.passed, foco?.failedBy], ["foco", 1, ["v1"]]);
  assert.equal(classify([{ recipe: "prod", row: row(c("a"), "web") }, { recipe: "v1", row: undefined }], ["web"]), null, "falta una respuesta");
  assert.equal(classify([{ recipe: "prod", row: row(c("a"), null, "timeout") }], ["web"]), null);

  const dir = mkdtempSync(join(tmpdir(), "evald-pools-"));
  try {
    const cases = [c("a"), c("b"), c("sin-etiqueta")];
    const label = (id: string, l: string, at = "t1") => ({ id, label: l, source: "claude" as const, at });
    const labels = new Map([["a", label("a", "web")], ["b", label("b", "web")]]);
    const truth = (x: Case) => (labels.has(x.id) ? [labels.get(x.id)!.label] : null);
    const runOf = (name: string, outs: Record<string, string>) => ({ recipe: { ...prodRecipe("route"), name }, zones: {}, rows: cases.map((x) => row(x, outs[x.id] ?? "web")) });
    let runs = [runOf("prod", { a: "web", b: "web" }), runOf("v1", { a: "web", b: "files_read" })];
    const first = assignPools("route", cases, labels, truth, runs, { refresh: false, dir });
    assert.deepEqual(first.rows.map((r) => [r.id, r.pool]), [["a", "hold"], ["b", "foco"]], "sin etiqueta no entra");
    runs = [runOf("prod", { a: "files_read", b: "web" }), runOf("v1", { a: "web", b: "web" })];
    const kept = assignPools("route", cases, labels, truth, runs, { refresh: false, dir });
    assert.deepEqual(kept.rows.map((r) => r.pool), ["hold", "foco"], "congelado: una variante nueva que falla en hold no lo mueve solo");
    labels.set("b", label("b", "web", "t2"));
    const relabeled = assignPools("route", cases, labels, truth, runs, { refresh: false, dir });
    assert.deepEqual(relabeled.rows.map((r) => r.pool), ["hold", "hold"], "la etiqueta cambió: se reclasifica");
    const pools = new Map(relabeled.rows.map((r) => [r.id, r]));
    assert.equal(poolOf(pools, c("nuevo")), "foco", "un caso sin clasificar cuenta como foco");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("summary con pools: las columnas miden el scope y hold cuenta aparte", async () => {
  const { summarizePoint, renderSummary } = await import("./summary.ts");
  const cases = [routeCase("f1", {}, { split: "dev", folder: "real" }), routeCase("f2", {}, { split: "dev", folder: "real" }), routeCase("h1", {}, { split: "dev", folder: "real" })];
  const row = (cs: Case, outcome: string): Row => ({ c: cs, signals: {}, outcome, error: null, ms: 0, tokens: 0, cached: true });
  const run = (name: string, outs: string[]) => ({ recipe: { ...prodRecipe("route"), name }, zones: {}, rows: cases.map((x, i) => row(x, outs[i])) });
  const hold = (x: Case) => x.id.startsWith("h");
  const s = summarizePoint("route", [run("prod", ["web", "files_read", "web"]), run("v1", ["web", "web", "files_read"])], () => ["web"], { scope: (x) => !hold(x), hold });
  const v1 = s.recipes.find((r) => r.name === "v1")!;
  assert.deepEqual([v1.cells.total.right, v1.cells.total.n, v1.cells.hold.right, v1.cells.hold.n], [2, 2, 0, 1], "v1 gana en foco pero rompe el caso de control");
  assert.equal(s.best, "v1");
  assert.match(renderSummary([s], { model: "m", filter: "f" }), /\| hold \|/);
});

test("coverage: opciones de ROOT (rutas, herramientas que D2 elige, etiquetas del contrato) y qué falta", async () => {
  const { coverageOf, d2Tools, optionsOf } = await import("./coverage.ts");
  const tools = d2Tools();
  assert.ok(tools.includes("search_content") && tools.includes("download_file"));
  assert.ok(!tools.includes("search") && !tools.includes("fetch"), "las internas de free_search no se ofrecen a D2");
  assert.ok(!tools.includes("claude_code"), "la única de su ruta: D2 no elige");
  assert.ok(optionsOf("route").includes("agents"));
  assert.deepEqual([...optionsOf("message_route")], ["correction", "status", "chat", "new_request"]);
  const label = (id: string, l: string) => ({ id, label: l, source: "claude" as const, at: "t" });
  const cs = ["a", "b", "c", "d"].map((id, i) => ({ ...binaryCase("continuation", "follow", 0.5, id), source: "real" as const, split: i === 3 ? ("holdout" as const) : ("dev" as const) }));
  const rows = coverageOf("continuation", cs, new Map(cs.map((x) => [x.id, label(x.id, "new")])), new Map());
  assert.equal(rows.find((r) => r.option === "new")?.gap, null);
  assert.equal(rows.find((r) => r.option === "follow")?.gap, "sin casos");
  const few = coverageOf("continuation", cs.slice(0, 2), new Map(cs.map((x) => [x.id, label(x.id, "new")])), new Map());
  assert.match(few.find((r) => r.option === "new")?.gap ?? "", /pocos/);
});

test("message_route decide como el enrutador de la sesión: estado por código, la más probable y duda con margen chico", async () => {
  const { routeMessage } = await import("../src/core/session/router.ts");
  const { DECISION_PROMPTS } = await import("../src/core/models/prompts.ts");
  const active = { request: "Ordená Descargas", items: ["listar", "mover"], question: null };
  const probsList: Record<string, number>[] = [
    { correction: 0.7, status: 0.1, chat: 0.1, new_request: 0.1 },
    { correction: 0.45, status: 0.05, chat: 0.05, new_request: 0.4 },
    { correction: 0.1, status: 0.1, chat: 0.2, new_request: 0.6 },
    { correction: 0.05, status: 0.05, chat: 0.85, new_request: 0.05 },
  ];
  for (const message of ["los PDF dejalos", "¿cómo vas?", "abrí la calculadora"]) {
    for (const probabilities of probsList) {
      const b = DECISION_PROMPTS.buildMessageRoute({ request: active.request, items: active.items, message });
      const c: Case = { ...routeCase("m", {}), point: "message_route", state: b.state, options: ["correction", "status", "chat", "new_request"], captured: b.questions as Questions, prod: { answers: { route: { type: "choice", choice: "x", probabilities } } } };
      const engine = await routeMessage({ routeMessage: async () => ({ probabilities }) } as never, active, message);
      const want = engine.kind === "new_request" ? "new_request" : engine.kind;
      assert.equal(prodOutcome(c), want, `${message} ${JSON.stringify(probabilities)}`);
    }
  }
});

test("live: corre una tarea contra la API, contesta su pregunta, revisa archivos y respuesta, y compara corridas", async () => {
  const { runLiveTask, compareLive } = await import("./live.ts");
  const { mkdtempSync, rmSync, writeFileSync, mkdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const sandbox = mkdtempSync(join(tmpdir(), "evald-live-"));
  try {
    const posted: { path: string; body: Record<string, unknown> }[] = [];
    let polls = 0;
    const api = {
      async get<T>(path: string): Promise<T> {
        if (path === "/session") return { active: null } as T;
        polls++;
        if (polls === 1) return { task: { id: "t1", state: "running" }, calls: [], result: null, waiting: { kind: "question", question: { id: "q1" } } } as T;
        // La tarea escribió el archivo con lo que contestó el usuario.
        mkdirSync(join(sandbox, "p"), { recursive: true });
        writeFileSync(join(sandbox, "p", "r.txt"), "reunión el lunes");
        return { task: { id: "t1", state: "completed", stopReason: null }, calls: [{ route: "files_write", tool: "write_file", status: "ok", verdict: "approved", args: {} }], result: { text: "Listo, lo guardé." }, waiting: null } as T;
      },
      async post<T>(path: string, body: unknown): Promise<T> {
        posted.push({ path, body: body as Record<string, unknown> });
        return (path === "/message" ? { route: "new_task", taskId: "t1" } : { ok: true }) as T;
      },
    };
    const task = { id: "p", about: "", message: "guardá", answers: ["en {DIR}\\r.txt"], expect: { tools: ["write_file"], files: [{ path: "{DIR}\\r.txt", contains: ["lunes"] }], answer: ["listo"] } };
    const r = await runLiveTask(task, { api, sandbox, tracesDir: join(sandbox, "sin-trazas"), timeoutMs: 20_000 });
    assert.equal(r.pass, true, JSON.stringify(r.checks));
    assert.equal(r.questions, 1);
    const answer = posted.find((p) => p.path === "/user-answer");
    assert.equal(answer?.body.answer, `en ${join(sandbox, "p")}\\r.txt`, "{DIR} se reemplaza por la carpeta de la tarea");
    const broken = { ...r, pass: false };
    const md = compareLive({ label: "prod", at: "", results: [r] }, { label: "v1", at: "", results: [broken] });
    assert.match(md, /se rompieron 1/);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
