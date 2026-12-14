/**
 * eval/exp/session_router.ts
 *
 * Mide el enrutador de mensajes de la sesión (doc de rediseño 05 §3) con el modelo de decisión real, sobre casos etiquetados a mano:
 *   - `is_answer` (`noul`): ¿el mensaje responde la pregunta abierta? Con los cortes de producción (`THRESHOLDS.isAnswer`): aciertos, duda (botones) y errores.
 *   - `message_route` (`choice` de 4): corrección, estado, charla o pedido nuevo, con el margen de producción (`messageRouteMargin`).
 * El error caro es el que no pregunta: un pedido nuevo tomado por respuesta, o una corrección perdida. La duda solo cuesta un botón.
 *
 * Uso: npx tsx eval/exp/session_router.ts [--dir=eval/datasets/session]
 * No toca `src/`.
 */

import fs from "node:fs";
import path from "node:path";

import { ConfigManager, Decision20Engine } from "../core/contract.ts";
import { routeMessage } from "../../src/core/session/router.ts";

interface AnswerCase {
  readonly id: string;
  readonly question: string;
  readonly message: string;
  readonly expect: boolean;
}
interface RouteCase {
  readonly id: string;
  readonly request: string;
  readonly items: string[];
  readonly message: string;
  readonly expect: string;
}

const arg = (name: string, fallback: string): string => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const dir = arg("dir", "eval/datasets/session");
const read = <T>(prefix: string): T[] =>
  fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith(".jsonl"))
    .flatMap((f) => fs.readFileSync(path.join(dir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as T));

async function main(): Promise<void> {
  const engine = new Decision20Engine(() => ConfigManager.getConfig());

  console.log("is_answer");
  const tally = { ok: 0, doubt: 0, wrong: 0 };
  for (const c of read<AnswerCase>("is_answer")) {
    const p = (await engine.isAnswer({ question: c.question, message: c.message })).answers;
    const r = await routeMessage({ isAnswer: async () => ({ answers: p }) as never, routeMessage: async () => ({ probabilities: { correction: 0, status: 0, chat: 0, new_request: 1 } }) as never }, { request: "x", items: [], question: c.question }, c.message);
    const got = r.kind === "answer" ? "answer" : r.kind === "clarify" ? "doubt" : "not";
    const verdict = got === "doubt" ? "doubt" : (got === "answer") === c.expect ? "ok" : "wrong";
    tally[verdict]++;
    console.log(`  ${verdict.padEnd(5)} ${c.id} p=${p.toFixed(2)} espera=${c.expect ? "sí" : "no"}  «${c.message}»`);
  }
  console.log(`  → ok ${tally.ok} · duda ${tally.doubt} · error ${tally.wrong}`);

  console.log("message_route");
  const t2 = { ok: 0, doubt: 0, wrong: 0 };
  const confusion: Record<string, number> = {};
  for (const c of read<RouteCase>("message_route")) {
    const d = await engine.routeMessage({ request: c.request, items: c.items, message: c.message });
    const r = await routeMessage({ routeMessage: async () => d }, { request: c.request, items: c.items, question: null }, c.message);
    const top = Object.entries(d.probabilities).sort((a, b) => b[1] - a[1]);
    const verdict = r.kind === "clarify" ? "doubt" : r.kind === c.expect ? "ok" : "wrong";
    t2[verdict]++;
    if (verdict !== "ok") confusion[`${c.expect}→${r.kind}`] = (confusion[`${c.expect}→${r.kind}`] ?? 0) + 1;
    console.log(`  ${verdict.padEnd(5)} ${c.id} ${top.slice(0, 2).map(([k, v]) => `${k}=${v.toFixed(2)}`).join(" ")} espera=${c.expect}  «${c.message}»`);
  }
  console.log(`  → ok ${t2.ok} · duda ${t2.doubt} · error ${t2.wrong}`, confusion);
}

void main();
