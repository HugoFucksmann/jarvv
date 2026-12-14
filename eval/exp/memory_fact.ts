/**
 * eval/exp/memory_fact.ts
 *
 * Mide la etapa generativa `memory_fact` (doc de rediseño 06 §3): de la frase de «acordate que…», el par clave → valor que se le ofrece guardar al usuario.
 * El valor tiene que salir copiado tal cual (rutas, nombres, números); la clave se lee a mano (2 a 6 palabras). Compara con la regla por código (`factFromSentence`),
 * que se usa cuando el generativo no responde.
 *
 * Uso: npx tsx eval/exp/memory_fact.ts [--file=eval/datasets/session/memory_fact_1.jsonl]
 * No toca `src/`.
 */

import fs from "node:fs";

import { ConfigManager, QwenEngine } from "../core/contract.ts";
import { factFromSentence } from "../../src/core/session/offers.ts";

interface Case {
  readonly id: string;
  readonly message: string;
  readonly value: string | null;
}

const file = process.argv.find((a) => a.startsWith("--file="))?.slice(7) ?? "eval/datasets/session/memory_fact_1.jsonl";
const cases = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Case);

const judge = (c: Case, fact: { key: string; value: string } | null): string => {
  if (c.value === null) return fact === null ? "ok" : "wrong";
  if (fact === null) return "null";
  const words = fact.key.trim().split(/\s+/).length;
  return fact.value.trim() === c.value ? (words <= 6 ? "ok" : "key") : "value";
};

async function main(): Promise<void> {
  const engine = new QwenEngine(() => ConfigManager.getConfig());
  const tally: Record<string, Record<string, number>> = { model: {}, code: {} };
  for (const c of cases) {
    const started = Date.now();
    const model = (await engine.proposeMemoryFact({ message: c.message })).fact;
    const ms = Date.now() - started;
    const code = factFromSentence(c.message);
    const vm = judge(c, model);
    const vc = judge(c, code);
    tally.model[vm] = (tally.model[vm] ?? 0) + 1;
    tally.code[vc] = (tally.code[vc] ?? 0) + 1;
    const show = (f: { key: string; value: string } | null) => (f === null ? "null" : `«${f.key}» → «${f.value}»`);
    console.log(`${c.id} modelo ${vm.padEnd(5)} ${show(model)} (${ms} ms) | código ${vc.padEnd(5)} ${show(code)}`);
  }
  console.log("modelo", tally.model, "código", tally.code);
}

void main();
