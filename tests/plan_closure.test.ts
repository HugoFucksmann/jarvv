/** Hallazgos y cierre por plan (rediseño F3b, doc 01 §5–6): anclaje de valores, evidencia del plan al vaciarse, `produce` y el bloque FINDINGS. */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { TaskContext } from "../src/core/ctx/index.ts";
import { findingsOf } from "../src/core/ctx/index.ts";
import { unanchoredValues } from "../src/core/engine/call/finding.ts";
import { Plan } from "../src/core/engine/task/plan.ts";
import { deliverItem, planEvidence } from "../src/core/engine/task/planClosure.ts";
import { DELIVER_RULE, deliverWriteProblem } from "../src/core/engine/call/deliver.ts";
import { renderPending } from "../src/core/render/pending.ts";
import { BUDGET } from "../src/core/budget.ts";
import type { DiskView } from "../src/core/types/disk.ts";
import { newContext } from "./fixtures.ts";

const initial = { by: "initial", of: null, rule: null } as const;
const FILE = "C:\\Users\\Ana\\viaje.md";

test("anclaje: números por sus dígitos, rutas y nombres propios tienen que estar en los datos", () => {
  const data = "status: found · [1] Hotel Aconcagua en Mendoza desde $18.565 por noche. Ver C:\\Users\\Ana\\hoteles.txt";
  assert.deepEqual(unanchoredValues("En Mendoza, el Hotel Aconcagua cuesta desde $18,565.", data), [], "1.234 y 1,234 son el mismo número");
  assert.deepEqual(unanchoredValues("Desde $25.000 por noche", data), ["25.000"]);
  assert.deepEqual(unanchoredValues("Está en c:/users/ana/hoteles.txt", data), [], "sin distinguir mayúsculas ni barras");
  assert.deepEqual(unanchoredValues("En Mendoza está el Sheraton", data), ["Sheraton"]);
  assert.deepEqual(unanchoredValues("Hay 3 hoteles baratos.", data), [], "un número de una cifra no se ancla (conteos)");
  assert.deepEqual(unanchoredValues("Hoteles baratos. Mendoza tiene varios", data), [], "una palabra que abre la oración no es un nombre");
  assert.deepEqual(unanchoredValues("San Rafael", "san rafael, mendoza"), [], "sin distinguir mayúsculas");
  assert.deepEqual(unanchoredValues("Córdoba", "Cordoba"), [], "sin distinguir tildes");
  assert.deepEqual(unanchoredValues("Opciones:\n- Hotel Aconcagua\n• Precios desde $18.565", data), [], "viñetas: la palabra que abre el ítem no es un nombre");
});

/** Un contexto con un plan: un ítem `gather` hecho con su hallazgo y uno de escritura hecho que escribió `FILE`. */
function planWithDeliverable(finding: string | null): { ctx: TaskContext; plan: Plan; gatherId: string; writeId: string } {
  const ctx = newContext("reactive");
  const [gatherId, writeId] = ctx.apply([
    { op: "add", target: "plan", value: { goal: "Buscar hoteles en Mendoza", origin: initial, order: 0, kind: "gather" } },
    { op: "add", target: "plan", value: { goal: "Guardar los hoteles en viaje.md", origin: initial, order: 1, kind: "act" } },
  ]).ids;
  const plan = new Plan(ctx);
  plan.start(ctx.get(gatherId) as never);
  const s1 = ctx.apply({ op: "add", target: "steps", value: { instruction: "Buscar hoteles en Mendoza", itemId: gatherId } }).ids[0];
  ctx.apply({ op: "add", target: "calls", value: { stepId: s1, route: "web", tool: "web_search", kind: "read", args: {}, sig: "a", status: "ok", summary: "status: found · Hotel Aconcagua $18.565", ref: null } });
  if (finding !== null) ctx.apply({ op: "set", target: `facts.finding_${gatherId}`, value: { value: finding, stepId: s1 } });
  ctx.apply({ op: "update", target: s1, value: { state: "completed" } });
  plan.complete(ctx.get(gatherId) as never);
  plan.start(ctx.get(writeId) as never);
  const s2 = ctx.apply({ op: "add", target: "steps", value: { instruction: "Guardar los hoteles en viaje.md", itemId: writeId } }).ids[0];
  const c2 = ctx.apply({ op: "add", target: "calls", value: { stepId: s2, route: "files_write", tool: "write_file", kind: "write", args: { path: FILE, content: "x" }, sig: "b", status: "ok", summary: "ok", ref: null } }).ids[0];
  ctx.apply({ op: "update", target: c2, value: { verdict: "approved", reason: null } });
  ctx.apply({ op: "update", target: s2, value: { state: "completed" } });
  plan.complete(ctx.get(writeId) as never);
  return { ctx, plan, gatherId, writeId };
}

const diskWith = (text: string | null): DiskView => ({
  exists: (p) => p === FILE && text !== null,
  isDirectory: () => false,
  size: () => text?.length ?? 0,
  readText: (p) => (p === FILE ? text : null),
});

test("produce: un ítem que no es gather y se cumple con una escritura que compone lo leído pasa a produce; el gather sigue gather", () => {
  const { ctx, gatherId, writeId } = planWithDeliverable("Hotel Aconcagua desde $18.565");
  const kinds = Object.fromEntries(ctx.find("plan", {}).map((i) => [i.id, i.kind]));
  assert.equal(kinds[gatherId], "gather");
  assert.equal(kinds[writeId], "produce");
});

test("evidencia: el entregable con los valores del hallazgo cubre el plan; sin ellos, un ítem de plantilla con el ítem gather y la ruta", () => {
  const ok = planWithDeliverable("Hotel Aconcagua desde $18.565");
  assert.deepEqual(planEvidence(ok.ctx, diskWith("# Viaje\n- Hotel Aconcagua: $18.565"), true), { gaps: [], rechecks: [], covered: true });

  const missing = planWithDeliverable("Hotel Aconcagua desde $18.565");
  const evidence = planEvidence(missing.ctx, diskWith("# Viaje\n- (pendiente)"), true);
  assert.equal(evidence.covered, false);
  assert.deepEqual(evidence.gaps, [deliverItem("Buscar hoteles en Mendoza", FILE, "Hotel Aconcagua desde $18.565", ["18.565", "Aconcagua"])]);
  assert.match(evidence.gaps[0], /^Add to the file C:\\Users\\Ana\\viaje\.md what was found about "Buscar hoteles en Mendoza": Hotel Aconcagua desde \$18\.565 — the file is missing: 18\.565, Aconcagua\./);
});

test("entrega: el ítem de plantilla solo escribe lo averiguado; un nombre o un número de memoria se rechaza antes de escribir", () => {
  const { ctx, plan } = planWithDeliverable("Hotel Aconcagua desde $18.565");
  const [deliverId] = plan.reopenWith([deliverItem("Buscar hoteles en Mendoza", FILE, "Hotel Aconcagua desde $18.565", ["18.565"])], DELIVER_RULE);
  const step = ctx.apply({ op: "add", target: "steps", value: { instruction: "agregar", itemId: deliverId } }).ids[0];
  const disk = diskWith("# Viaje\n- Hotel Aconcagua");
  assert.equal(deliverWriteProblem(ctx, step, { path: FILE, content: "- Hotel Aconcagua: desde $18.565" }, disk), null, "lo averiguado pasa");
  const problem = deliverWriteProblem(ctx, step, { path: FILE, oldText: "x", newText: "- Hotel Aconcagua y el Valle de Uco desde $40.000" }, disk);
  assert.match(problem ?? "", /not in what the task found: 40\.000, Valle, Uco/);
  // Un paso de otro ítem no se revisa.
  const other = ctx.find("steps", {})[0].id;
  assert.equal(deliverWriteProblem(ctx, other, { path: FILE, content: "Sheraton $99.999" }, disk), null);
});

test("evidencia: un resumen que tiene la mayoría de los valores del hallazgo no es hueco; uno que lo ignora, sí", () => {
  const rich = "Hotel Aconcagua desde $18.565; Hotel Sheraton desde $40.000; Compará 1.927 hoteles en Mendoza Capital";
  const summary = planWithDeliverable(rich);
  assert.deepEqual(planEvidence(summary.ctx, diskWith("- Aconcagua: $18.565\n- Sheraton: $40.000\n(Mendoza)"), true).gaps, [], "faltan 2 de 6 (ruido de la página)");
  const ignored = planWithDeliverable(rich);
  assert.equal(planEvidence(ignored.ctx, diskWith("- Aconcagua: $18.565"), true).gaps.length, 1, "faltan 4 de 6");
});

test("evidencia: con un hueco, el ítem que solo leyó el entregable («corroborar») se repite después de la entrega", () => {
  const { ctx, plan } = planWithDeliverable("Hotel Aconcagua desde $18.565");
  const [checkId] = ctx.apply({ op: "add", target: "plan", value: { goal: "Corroborar que viaje.md tiene todo", origin: initial, order: 2, kind: "act" } }).ids;
  plan.start(ctx.get(checkId) as never);
  const s3 = ctx.apply({ op: "add", target: "steps", value: { instruction: "Corroborar", itemId: checkId } }).ids[0];
  const c3 = ctx.apply({ op: "add", target: "calls", value: { stepId: s3, route: "files_read", tool: "read_file", kind: "read", args: { path: FILE }, sig: "c", status: "ok", summary: "ok", ref: null } }).ids[0];
  ctx.apply({ op: "update", target: c3, value: { verdict: "approved", reason: null } });
  ctx.apply({ op: "update", target: s3, value: { state: "completed" } });
  plan.complete(ctx.get(checkId) as never);

  const evidence = planEvidence(ctx, diskWith("# Viaje\n- (pendiente)"), true);
  assert.equal(evidence.gaps.length, 1);
  assert.deepEqual(evidence.rechecks, ["Corroborar que viaje.md tiene todo"]);
  const added = plan.reopenWith(evidence.gaps, DELIVER_RULE, evidence.rechecks);
  assert.deepEqual(added.map((id) => (ctx.get(id) as { origin: { rule: string } }).origin.rule), [DELIVER_RULE, "recheck"], "la verificación va después de la entrega");
  assert.deepEqual(planEvidence(ctx, diskWith("# Viaje\n- Hotel Aconcagua: $18.565"), true).rechecks, [], "sin huecos no se repite nada");
});

test("evidencia: lo que no se puede comprobar no es hueco pero tampoco cubre (decide Decisión 5)", () => {
  const unreadable = planWithDeliverable("Hotel Aconcagua desde $18.565");
  assert.deepEqual(planEvidence(unreadable.ctx, diskWith(null), true), { gaps: [], rechecks: [], covered: false }, "archivo que no se lee");

  const noFinding = planWithDeliverable(null);
  assert.deepEqual(planEvidence(noFinding.ctx, diskWith("# Viaje"), true), { gaps: [], rechecks: [], covered: false }, "gather sin hallazgo con extracción disponible");
  assert.deepEqual(planEvidence(noFinding.ctx, diskWith("# Viaje"), false), { gaps: [], rechecks: [], covered: true }, "sin extracción, el gather se verificó como antes");
});

test("FINDINGS: los hallazgos van en su propio bloque (no en STATE), en el orden del plan", () => {
  const { ctx } = planWithDeliverable("Hotel Aconcagua desde $18.565");
  assert.deepEqual(findingsOf(ctx.snapshot()).map((f) => f.finding), ["Hotel Aconcagua desde $18.565"]);
  const text = renderPending(ctx.view.forPending([], { recentWindows: BUDGET.recentWindows, feedback: null }), { caps: BUDGET.caps });
  assert.match(text, /FINDINGS:\n<obs>\nBuscar hoteles en Mendoza => Hotel Aconcagua desde \$18\.565/);
  assert.doesNotMatch(text, /STATE:[\s\S]*finding_/, "el hecho del hallazgo no se repite como estado del entorno");
});
