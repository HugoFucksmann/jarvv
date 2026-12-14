/**
 * eval/exp/finding.ts
 *
 * Mide la etapa generativa `finding` (hallazgo de un ítem `gather`, doc de rediseño 01 §5) con el modelo real. Cada caso tiene el ítem, los datos de la lectura y lo que el
 * hallazgo tiene que traer: `all` (todos), `any` (al menos uno) o `expectNull`. Además se cuenta lo que el código rechazaría: valores del hallazgo que no están en los datos
 * (`unanchoredValues`). El fallo visto en la traza de Mendoza: con ítems amplios («Obtener información sobre…») el modelo copiaba el título del primer resultado.
 *
 * Uso: npx tsx eval/exp/finding.ts [--dir=eval/datasets/finding] [--verbose]
 * No toca `src/`.
 */

import fs from "node:fs";
import path from "node:path";

import { ConfigManager, QwenEngine } from "../core/contract.ts";
import { unanchoredValues } from "../../src/core/engine/call/finding.ts";

interface Case {
  readonly id: string;
  readonly item: string;
  readonly data: string;
  readonly all?: string[];
  readonly any?: string[];
  readonly expectNull?: boolean;
  readonly acceptNull?: boolean;
}

const dir = process.argv.find((a) => a.startsWith("--dir="))?.slice(6) ?? "eval/datasets/finding";
const verbose = process.argv.includes("--verbose");
const fold = (s: string): string => s.toLowerCase();

async function main(): Promise<void> {
  const engine = new QwenEngine(() => ConfigManager.getConfig());
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl"))) {
    const cases = fs.readFileSync(path.join(dir, file), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Case);
    let ok = 0;
    let unanchored = 0;
    for (const c of cases) {
      const finding = (await engine.extractFinding({ item: c.item, data: c.data })).finding;
      let pass: boolean;
      let why = "";
      if (finding === null) {
        pass = c.expectNull === true || c.acceptNull === true;
        why = "null";
      } else if (c.expectNull === true) {
        pass = false;
        why = "esperaba null";
      } else {
        const missing = (c.all ?? []).filter((v) => !fold(finding).includes(fold(v)));
        const anyOk = c.any === undefined || c.any.some((v) => fold(finding).includes(fold(v)));
        pass = missing.length === 0 && anyOk;
        why = missing.length > 0 ? `faltan ${missing.join(", ")}` : anyOk ? "" : `ninguno de ${c.any?.join(", ")}`;
        const loose = unanchoredValues(finding, c.data, { paths: false });
        if (loose.length > 0) {
          unanchored++;
          why += ` · sin anclar: ${loose.join(", ")}`;
        }
      }
      if (pass) ok++;
      if (!pass || verbose) console.log(`  ${pass ? "ok   " : "FALLA"} ${c.id} ${why}\n        → ${finding === null ? "null" : finding.replace(/\n/g, " ").slice(0, 220)}`);
    }
    console.log(`${file}: ${ok}/${cases.length} · con valores sin anclar ${unanchored}`);
  }
}

void main();
