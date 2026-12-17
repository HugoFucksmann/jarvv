/**
 * eval/core/variant_modes.test.ts
 *
 * Opciones del backend y modos de variante: D1 y D2 ofrecen siempre las opciones del catálogo (no las declara el caso), una variante
 * `prompt` no puede cambiar preguntas ni opciones, y una `structure` no es comparable contra la baseline.
 * Ejecución: `npx tsx --test eval/core/variant_modes.test.ts`
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, describe, it } from "node:test";
import { createEvalClients, executeComparisonBatch } from "./batch.ts";
import { createMockDecisionClient } from "./client/mock.ts";
import { oracleDecisionResponder } from "./client/oracle.ts";
import { validateCase } from "./case.ts";
import { parseConfig } from "./config.ts";
import { DECISION_PROMPTS, EXECUTABLE_ROUTES, SYSTEM_TOOL_MANIFEST } from "./contract.ts";
import type { DecisionInput, ExecutableRoute } from "./contract.ts";
import { loadDatasets } from "./datasets.ts";
import { createCollector } from "./graders/common.ts";
import { offeredRoutes, offeredTools } from "./offered.ts";
import { buildQuestionResults, gradeExtraQuestions } from "./questions.ts";
import { materializeScenario } from "./scenario.ts";
import type { Scenario } from "./stages/types.ts";
import type { ChoiceQ, DecisionRequest, ScoreQ, Variant } from "./types.ts";
import { inheritedOptions, withTaggedProd } from "./variants/inherited.ts";
import { DecisionParseError, extractScore, extractUpperMass } from "./variants/labels.ts";
import { listActiveVariantFiles, loadVariantSpec, parseVariantExport } from "./variants/load.ts";
import { mergePatch, patchFromRequests } from "../auto/patchVariant.ts";

const tmp: string[] = [];
after(() => {
  for (const d of tmp) rmSync(d, { recursive: true, force: true });
});

const routeScenario: Scenario = { mode: "reactive", request: "Fijate qué versión tiene package.json", steps: [{ state: "running" }] };
const toolScenario = (route: ExecutableRoute): Scenario => ({ ...routeScenario, at: { route } });

const choiceOf = (req: DecisionRequest, key: string): ChoiceQ => {
  const q = req.questions[key];
  assert.equal(q.type, "choice");
  return q as ChoiceQ;
};

/** Variante `prompt` o `structure` que envuelve D1 y modifica el `criteria` con `edit`. */
function routeVariant(mode: Variant["mode"], edit: (criteria: Record<string, string>) => Record<string, string>): Variant {
  const buildRouteChoice = (data: Parameters<typeof DECISION_PROMPTS.buildRouteChoice>[0]): DecisionInput => {
    const base = DECISION_PROMPTS.buildRouteChoice(data);
    const q = base.questions.route;
    if (q.type !== "choice") throw new Error("route debe ser choice");
    return { ...base, questions: { route: { ...q, criteria: edit(q.criteria) } } };
  };
  return { name: `route_${mode}_test`, mode, prompts: { DECISION_PROMPTS: { buildRouteChoice } } };
}

describe("opciones del backend (D1 y D2)", () => {
  it("D1 ofrece siempre todas las rutas ejecutables, en el orden del catálogo", () => {
    assert.deepEqual(offeredRoutes(), [...EXECUTABLE_ROUTES]);
    const req = materializeScenario("route", routeScenario).request as DecisionRequest;
    assert.deepEqual(Object.keys(choiceOf(req, "route").criteria), [...EXECUTABLE_ROUTES]);
  });

  it("D2 ofrece, por cada ruta, todas las herramientas visibles de su grupo y ninguna interna", () => {
    for (const route of EXECUTABLE_ROUTES) {
      const expected = SYSTEM_TOOL_MANIFEST.filter((d) => d.route === route && d.internal !== true).map((d) => d.name);
      assert.deepEqual(offeredTools(route), expected);
      const req = materializeScenario("tool_choice", toolScenario(route)).request as DecisionRequest;
      assert.deepEqual(Object.keys(choiceOf(req, "selected_tool").criteria), expected, `ruta ${route}`);
    }
    const internals = SYSTEM_TOOL_MANIFEST.filter((d) => d.internal === true).map((d) => d.name);
    assert.ok(internals.length > 0);
    const web = materializeScenario("tool_choice", toolScenario("web")).request as DecisionRequest;
    for (const name of internals) assert.equal(name in choiceOf(web, "selected_tool").criteria, false);
  });

  it("el caso no declara las opciones: at.routes, at.tools y claves desconocidas de at son error de carga", () => {
    assert.throws(() => materializeScenario("route", { ...routeScenario, at: { routes: ["web"] } as never }), /at\.routes ya no existe/);
    assert.throws(() => materializeScenario("tool_choice", { ...routeScenario, at: { route: "files_read", tools: ["read_file"] } as never }), /at\.tools ya no existe/);
    assert.throws(() => materializeScenario("route", { ...routeScenario, at: { rotue: "web" } as never }), /clave desconocida 'at\.rotue'/);
  });
});

describe("modos de variante", () => {
  it("el export de una variante exige `name` y un `mode` válido", () => {
    assert.throws(() => parseVariantExport("x", { name: "x" }), /falta `mode`/);
    assert.throws(() => parseVariantExport("x", { name: "x", mode: "otro" }), /falta `mode`/);
    assert.throws(() => parseVariantExport("x", { name: "y", mode: "prompt" }), /name="x"/);
    assert.equal(parseVariantExport("x", { name: "x", mode: "structure" }).mode, "structure");
  });

  it("prod es mode prompt", async () => {
    assert.equal((await loadVariantSpec("prod")).variant.mode, "prompt");
  });

  it("una variante prompt que solo cambia textos pasa y se ve en el request", () => {
    const v = routeVariant("prompt", (c) => Object.fromEntries(Object.keys(c).map((k) => [k, `${k} (nuevo texto)`])));
    const req = materializeScenario("route", routeScenario, v).request as DecisionRequest;
    const criteria = choiceOf(req, "route").criteria;
    assert.deepEqual(Object.keys(criteria), [...EXECUTABLE_ROUTES]);
    assert.ok(Object.values(criteria).every((t) => t.includes("(nuevo texto)")));
  });

  it("una variante prompt que quita, agrega o reordena opciones falla con el motivo", () => {
    const quita = routeVariant("prompt", ({ web: _web, ...rest }) => rest);
    assert.throws(() => materializeScenario("route", routeScenario, quita), /mode "prompt".*opciones de 'route'/);
    const agrega = routeVariant("prompt", (c) => ({ ...c, inventada: "otra" }));
    assert.throws(() => materializeScenario("route", routeScenario, agrega), /inventada/);
    const reordena = routeVariant("prompt", (c) => Object.fromEntries(Object.entries(c).reverse()));
    assert.throws(() => materializeScenario("route", routeScenario, reordena), /mode "prompt"/);
  });

  it("una variante prompt incompleta falla: las opciones que no escribió salen del texto de producción", () => {
    // Pisa solo `web` y hereda las otras cinco de `src`.
    const incompleta = routeVariant("prompt", (c) => ({ ...c, web: "Todo lo que sea internet." }));
    assert.throws(
      () => materializeScenario("route", routeScenario, incompleta),
      /incompleta: las opciones route\.terminal, route\.files_read, route\.files_write, route\.multimedia/,
    );
    // Pisa todas, y una con el mismo texto que producción: es escribirla a propósito, no heredarla.
    const prodRoute = choiceOf(materializeScenario("route", routeScenario).request as DecisionRequest, "route").criteria;
    const completa = routeVariant("prompt", (c) => Object.fromEntries(Object.keys(c).map((k) => [k, k === "web" ? prodRoute.web : `${k} propio`])));
    const criteria = choiceOf(materializeScenario("route", routeScenario, completa).request as DecisionRequest, "route").criteria;
    assert.equal(criteria.web, prodRoute.web);
    assert.equal(criteria.terminal, "terminal propio");
  });

  it("la marca de producción no queda en los builders después de validar", () => {
    const incompleta = routeVariant("prompt", (c) => ({ ...c, web: "x" }));
    assert.throws(() => materializeScenario("route", routeScenario, incompleta));
    const req = materializeScenario("route", routeScenario).request as DecisionRequest;
    assert.ok(Object.values(choiceOf(req, "route").criteria).every((t) => !t.includes("⁣")));
  });

  it("`--auto`: lo que el optimizador no escribe se completa con el texto de producción de cada opción", () => {
    const prodReq = materializeScenario("route", routeScenario).request as DecisionRequest;
    const patch = mergePatch(patchFromRequests([prodReq]), { criteria: { route: { web: "Todo lo de internet." } } });
    const route = (patch.criteria?.route ?? {}) as Record<string, string>;
    assert.deepEqual(Object.keys(route), [...EXECUTABLE_ROUTES]);
    assert.equal(route.web, "Todo lo de internet.");
    assert.equal(route.terminal, choiceOf(prodReq, "route").criteria.terminal);
  });

  it("una variante structure puede cambiar las opciones", () => {
    const v = routeVariant("structure", ({ web: _web, ...rest }) => rest);
    const req = materializeScenario("route", routeScenario, v).request as DecisionRequest;
    assert.equal("web" in choiceOf(req, "route").criteria, false);
  });

  it("el reporte no compara una variante structure contra la baseline y la marca no comparable", async () => {
    const root = mkdtempSync(join(tmpdir(), "eval-modes-"));
    tmp.push(root);
    const cfg = parseConfig(["--client=oracle", "--dataset=smoke", "--stages=route", "--label=modes_test"]);
    const prod = await loadVariantSpec("prod");
    const structure = routeVariant("structure", (c) => c);
    const datasets = {
      prod: loadDatasets(cfg.datasetSpecs, { stages: ["route"] }),
      [structure.name]: loadDatasets(cfg.datasetSpecs, { stages: ["route"] }, structure),
    };
    const res = await executeComparisonBatch({
      cfg,
      variants: [
        { spec: "prod", hash: prod.hash, variant: prod.variant },
        { spec: structure.name, hash: "h", variant: structure },
      ],
      datasetsByVariant: new Map(Object.entries(datasets)),
      stageFilter: ["route"],
      clients: createEvalClients(cfg),
      resultsRoot: root,
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    const row = res.report.variants.find((v) => v.variant === structure.name);
    assert.equal(row?.comparable, false);
    assert.equal(row?.deltaPassRate, undefined);
    assert.equal(row?.signTestP, undefined);
    assert.equal(res.report.deltas.some((d) => d.variant === structure.name), false);
    assert.ok(res.report.warnings.some((w) => w.includes('mode "structure"')));
    assert.equal(res.report.variants.find((v) => v.variant === "prod")?.comparable, undefined);
  });

  it("parseVariantExport rechaza resolve en mode prompt", () => {
    assert.throws(
      () => parseVariantExport("x", { name: "x", mode: "prompt", resolve: { d0: () => ({ kind: "chat", probabilities: {}, multi: 0 }) } }),
      /resolve.*structure/,
    );
  });

  it("una variante structure en d0 con preguntas distintas y resolve.d0 pasa el grader", async () => {
    const root = mkdtempSync(join(tmpdir(), "eval-modes-d0-"));
    tmp.push(root);
    const cfg = parseConfig(["--client=mock", "--dataset=smoke", "--stages=d0", "--label=d0_resolve_test"]);
    const d0Struct: Variant = {
      name: "d0_struct_test",
      mode: "structure",
      prompts: {
        DECISION_PROMPTS: {
          buildFirstQuery: ({ request }) => ({
            state: `Request: ${request}`,
            questions: {
              action: {
                type: "choice",
                instructions: "How many actions?",
                criteria: { none: "No actions", one: "One action", many: "Many actions" },
              },
            },
          }),
        },
      },
      resolve: {
        d0: (answers) => {
          const action = answers.action as { choice?: string; probabilities?: Record<string, number> } | undefined;
          const map: Record<string, "chat" | "single" | "multi"> = { none: "chat", one: "single", many: "multi" };
          const kind = map[action?.choice ?? "one"] ?? "single";
          return { kind, probabilities: action?.probabilities ?? {}, multi: kind === "multi" ? 1 : 0 };
        },
      },
    };
    const datasets = {
      [d0Struct.name]: loadDatasets(cfg.datasetSpecs, { stages: ["d0"] }, d0Struct),
    };
    const res = await executeComparisonBatch({
      cfg,
      variants: [{ spec: d0Struct.name, hash: "h", variant: d0Struct }],
      datasetsByVariant: new Map(Object.entries(datasets)),
      stageFilter: ["d0"],
      clients: createEvalClients(cfg),
      resultsRoot: root,
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.report.variants[0]?.variant, d0Struct.name);
  });

  it("soporta preguntas score en validación, inherited, labels, mock, oracle y graders", async () => {
    const scale = ["Nada", "Poco", "Parcial", "Bastante", "Completo"] as const;
    const baseCase = (qOverride: unknown, answersOverride?: unknown) => ({
      id: "score-1",
      stage: "d0",
      request: {
        type: "decision",
        state: "Request: check status",
        questions: {
          kind: { type: "choice", instructions: "Pick", criteria: { chat: "c", single: "s", multi: "m" } },
          multi: { type: "noul", instructions: "Multi?" },
          depth: qOverride,
        },
      },
      expect: {
        expectedKind: "single",
        ...(answersOverride !== undefined ? { answers: { depth: answersOverride } } : {}),
      },
    });

    assert.equal(
      validateCase(baseCase({ type: "score", instructions: "Rate depth", criteria: [...scale] }, { minScore: 2, minUpperMass: 0.6 })).ok,
      true,
    );
    assert.equal(validateCase(baseCase({ type: "score", instructions: "Too short", criteria: ["Solo uno"] })).ok, false);
    assert.equal(
      validateCase(baseCase({ type: "score", instructions: "Empty item", criteria: ["A", ""] })).ok,
      false,
    );
    assert.equal(
      validateCase(baseCase({ type: "score", instructions: "Range", criteria: [...scale] }, { minScore: 3, maxScore: 1 })).ok,
      false,
    );
    assert.equal(
      validateCase(baseCase({ type: "score", instructions: "Out of bounds", criteria: [...scale] }, { score: 5 })).ok,
      false,
    );
    assert.equal(
      validateCase(baseCase({ type: "score", instructions: "Mix", criteria: [...scale] }, { choice: "chat", score: 2 })).ok,
      false,
    );

    const tagged = withTaggedProd(() => {
      const base = DECISION_PROMPTS.buildFirstQuery({ request: "hola" });
      return {
        ...base,
        questions: {
          ...base.questions,
          depth: { type: "score" as const, instructions: "Rate", criteria: [...scale] },
        },
      };
    });
    assert.equal(Array.isArray((tagged.questions.depth as ScoreQ).criteria), true);
    assert.deepEqual((tagged.questions.depth as ScoreQ).criteria, [...scale]);
    const inherited = inheritedOptions({ type: "decision", ...tagged });
    assert.equal(inherited.some((o) => o.startsWith("kind.")), true);
    assert.equal(inherited.some((o) => o.startsWith("depth.")), false);

    const parsedScore = extractScore(
      { depth: { score: 3.2, probabilities: { "0": 0.05, "1": 0.05, "2": 0.2, "3": 0.4, "4": 0.3 } } },
      "depth",
      scale,
    );
    assert.equal(parsedScore.score, 3.2);
    const mass = extractUpperMass(
      { depth: { score: 3.2, probabilities: { "0": 0.05, "1": 0.05, "2": 0.2, "3": 0.4, "4": 0.3 } } },
      "depth",
      scale,
    );
    assert.ok(Math.abs(mass - 0.9) < 1e-9);
    assert.throws(() => extractUpperMass({ depth: { score: 2, probabilities: {} } }, "depth", scale), DecisionParseError);

    const req: DecisionRequest = {
      type: "decision",
      state: "Request: check status",
      questions: {
        kind: { type: "choice", instructions: "Pick", criteria: { chat: "c", single: "s", multi: "m" } },
        multi: { type: "noul", instructions: "Multi?" },
        depth: { type: "score", instructions: "Depth?", criteria: [...scale] },
      },
    };
    const mockClient = createMockDecisionClient({ url: "http://127.0.0.1:11434", model: "d3:2b" });
    const mockRes = await mockClient.call(req, 1000, { stage: "d0", expect: { expectedKind: "single" } });
    assert.equal(mockRes.ok, true);
    if (mockRes.ok) {
      const qr = buildQuestionResults({
        rawOutput: mockRes.rawOutput,
        sentReq: req,
        stage: "d0",
        expect: { expectedKind: "single", answers: { depth: { minScore: 2, minUpperMass: 0.7 } } },
        canonicalExpected: "single",
      });
      assert.equal(qr.depth.type, "score");
      assert.equal(qr.depth.score, 4);
      assert.equal(qr.depth.answer, "4");
      assert.ok((qr.depth.upperMass ?? 0) >= 0.95);
      const col = createCollector();
      gradeExtraQuestions(qr, { depth: { minScore: 2, minUpperMass: 0.7 } }, col.collector);
      assert.equal(col.passed, true);
    }

    const oracleRaw = oracleDecisionResponder(
      { url: "http://127.0.0.1:11434/v1/systemone", body: { state: req.state, questions: req.questions } },
      req,
      { stage: "d0", expect: { expectedKind: "single", answers: { depth: { score: 2, minProbability: 0.9 } } } },
    );
    const oracleQr = buildQuestionResults({
      rawOutput: oracleRaw,
      sentReq: req,
      stage: "d0",
      expect: { expectedKind: "single", answers: { depth: { score: 2, minProbability: 0.9 } } },
      canonicalExpected: "single",
    });
    assert.equal(oracleQr.depth.answer, "2");
    assert.equal(oracleQr.depth.correct, true);
    const col2 = createCollector();
    gradeExtraQuestions(oracleQr, { depth: { score: 2, minProbability: 0.9 } }, col2.collector);
    assert.equal(col2.passed, true);
  });

  it("variante structure con choice + noul + score y resolve tipado es comparable contra prod y respeta comparable:false", async () => {
    const root = mkdtempSync(join(tmpdir(), "eval-modes-comp-"));
    tmp.push(root);
    const cfg = parseConfig(["--client=mock", "--dataset=d0_variedad", "--stages=d0", "--limit=8", "--label=comp_test"]);
    const prod = await loadVariantSpec("prod");
    const mixedResolve: Variant = {
      name: "d0_mixed_resolve",
      mode: "structure",
      prompts: {
        DECISION_PROMPTS: {
          buildFirstQuery: ({ request }) => ({
            state: `Request: ${request}`,
            questions: {
              intent: {
                type: "choice",
                instructions: "Intent?",
                criteria: { chat: "Conversational only", action: "Needs PC/web actions" },
              },
              needs_action: { type: "noul", instructions: "Does it touch files/system/web?" },
              complexity: {
                type: "score",
                instructions: "How many actions?",
                criteria: ["0 steps", "1 step", "2+ steps"],
              },
            },
          }),
        },
      },
      resolve: {
        d0: (answers, sentReq) => {
          const scoreQ = sentReq.questions.complexity as ScoreQ;
          const { score } = extractScore(answers, "complexity", scoreQ.criteria);
          const intent = answers.intent?.choice;
          const multi = answers.needs_action?.noul ?? 0;
          const kind = intent === "chat" ? "chat" : score >= 1.5 ? "multi" : "single";
          return {
            kind,
            probabilities: { chat: kind === "chat" ? 0.9 : 0.05, single: kind === "single" ? 0.9 : 0.05, multi: kind === "multi" ? 0.9 : 0.05 },
            multi,
          };
        },
      },
    };
    const forcedNonComp: Variant = { ...mixedResolve, name: "d0_forced_non_comp", comparable: false };

    const datasets = {
      prod: loadDatasets(cfg.datasetSpecs, { stages: ["d0"], limit: 8 }),
      [mixedResolve.name]: loadDatasets(cfg.datasetSpecs, { stages: ["d0"], limit: 8 }, mixedResolve),
      [forcedNonComp.name]: loadDatasets(cfg.datasetSpecs, { stages: ["d0"], limit: 8 }, forcedNonComp),
    };

    const res = await executeComparisonBatch({
      cfg,
      variants: [
        { spec: "prod", hash: prod.hash, variant: prod.variant },
        { spec: mixedResolve.name, hash: "h1", variant: mixedResolve },
        { spec: forcedNonComp.name, hash: "h2", variant: forcedNonComp },
      ],
      datasetsByVariant: new Map(Object.entries(datasets)),
      stageFilter: ["d0"],
      clients: createEvalClients(cfg),
      resultsRoot: root,
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;

    const mixedRow = res.report.variants.find((v) => v.variant === mixedResolve.name);
    assert.equal(mixedRow?.comparable, undefined);
    assert.notEqual(mixedRow?.deltaPassRate, undefined);
    assert.equal(res.report.deltas.some((d) => d.variant === mixedResolve.name), true);
    assert.equal(
      mixedRow && (mixedRow.regressions + mixedRow.improvements > 0 ? mixedRow.signTestP !== undefined : true),
      true,
    );
    assert.equal(res.report.warnings.some((w) => w.includes(mixedResolve.name)), false);

    const nonCompRow = res.report.variants.find((v) => v.variant === forcedNonComp.name);
    assert.equal(nonCompRow?.comparable, false);
    assert.equal(nonCompRow?.deltaPassRate, undefined);
    assert.equal(res.report.deltas.some((d) => d.variant === forcedNonComp.name), false);
    assert.ok(res.report.warnings.some((w) => w.includes(forcedNonComp.name)));
  });

  it("inheritedOptions detecta criterios heredados en buildRequirementsCheck (choice + noul + score) y todas las variantes activas cargan sin heredar", async () => {
    const taggedParts = withTaggedProd(() =>
      DECISION_PROMPTS.buildRequirementsCheck({
        request: "Buscar clima y guardar",
        requirements: ["Buscar clima"],
        reads: "Soleado 22C",
        deliverable: "# Clima\nSoleado 22C",
      }),
    );
    assert.equal(inheritedOptions({ type: "decision", ...taggedParts.types }).includes("t0.info"), true);
    assert.equal(inheritedOptions({ type: "decision", ...taggedParts.reads }).includes("g0.true"), true);
    assert.equal(inheritedOptions({ type: "decision", ...taggedParts.deliverable! }).includes("d0.0"), true);

    const incompleteReqVariant: Variant = {
      name: "req_incomplete_test",
      mode: "prompt",
      prompts: {
        DECISION_PROMPTS: {
          buildRequirementsCheck: (data) => {
            const base = DECISION_PROMPTS.buildRequirementsCheck(data);
            return {
              ...base,
              deliverable: base.deliverable === null ? null : { ...base.deliverable, state: `Strict check.\n${base.deliverable.state}` },
            };
          },
        },
      },
    };
    assert.throws(
      () =>
        materializeScenario(
          "requirements",
          {
            mode: "reactive",
            request: "Buscar clima",
            at: { part: "deliverable", requirements: ["Buscar clima"], deliverable: "# Clima\n22C" },
          },
          incompleteReqVariant,
        ),
      /d0\.0/,
    );

    // Solo las variantes versionadas: `_ganadoras/` y `_auto/` son salida local del optimizador (ignoradas por git) y quedan viejas cuando producción cambia sus preguntas.
    const versioned = listActiveVariantFiles()
      .filter((file) => !/[\\/]_(?:ganadoras|auto)[\\/]/.test(file))
      .map((file) => basename(file, ".ts"));
    for (const activeName of [...new Set(versioned)].sort()) {
      const loaded = await loadVariantSpec(activeName);
      assert.doesNotThrow(() => loadDatasets(["eval/datasets/smoke.jsonl"], {}, loaded.variant), `variante activa '${activeName}' no debe heredar opciones`);
    }
  });
});
