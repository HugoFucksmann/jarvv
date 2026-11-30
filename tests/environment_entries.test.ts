/**
 * Entorno de la PC en el contexto: la carpeta personal y las carpetas conocidas con su ruta real (fuente `environment` de `recalled`). Solo la generación de argumentos las ve.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { argsRenderOptions, argsViewOptions, finalViewOptions } from "../src/core/engine/shared/decisionInputs.ts";
import { environmentEntries } from "../src/core/engine/shared/recalled.ts";
import { renderArgs } from "../src/core/render/index.ts";
import { newContext } from "./fixtures.ts";

const HOME = "C:\\Users\\hugof";

test("environmentEntries: la carpeta personal y las conocidas con su ruta real, en orden; lo que no se consultó no va", () => {
  const entries = environmentEntries({ platform: "windows", home: HOME, desktop: `${HOME}\\OneDrive\\Escritorio`, documents: `${HOME}\\Documents`, downloads: `${HOME}\\Downloads` });
  assert.deepEqual(
    entries.map((e) => [e.source, e.key, e.value]),
    [
      ["environment", "home", HOME],
      ["environment", "desktop", `${HOME}\\OneDrive\\Escritorio`],
      ["environment", "documents", `${HOME}\\Documents`],
      ["environment", "downloads", `${HOME}\\Downloads`],
    ],
  );
  assert.deepEqual(environmentEntries({ platform: "windows", home: HOME }).map((e) => e.key), ["home"], "si la consulta de carpetas falló, solo la personal");
  assert.deepEqual(environmentEntries({ platform: "windows", home: "" }), []);
});

test("vista de argumentos: el entorno va en su bloque ENV (las 4 rutas), sin entrar a MEMORY; la respuesta final no lo ve", () => {
  const ctx = newContext("reactive");
  const folders = environmentEntries({ platform: "windows", home: HOME, desktop: `${HOME}\\Desktop`, documents: `${HOME}\\Documents`, downloads: `${HOME}\\Downloads` });
  const memory = { stepId: null, source: "user_memory", key: "carpeta jarvis", value: `${HOME}\\Desktop\\jarvis`, from: null } as const;
  ctx.apply([...folders, memory].map((value) => ({ op: "add", target: "recalled", value }) as const));

  const view = ctx.view.forArgs(argsViewOptions());
  assert.equal(view.recalled.filter((r) => r.source === "environment").length, 4);
  assert.equal(view.recalled.filter((r) => r.source === "user_memory").length, 1);
  const text = renderArgs(view, argsRenderOptions()).text;
  assert.ok(text.includes(`ENV:\n<obs>\nhome=${HOME}\ndesktop=${HOME}\\Desktop\ndocuments=${HOME}\\Documents\ndownloads=${HOME}\\Downloads\n</obs>`), text);
  const memoryBlock = text.slice(text.indexOf("MEMORY"));
  assert.ok(!memoryBlock.includes("home=") && !memoryBlock.includes("desktop="), "el entorno no se mezcla con la memoria");
  assert.ok(text.includes("carpeta jarvis"), "la memoria sigue en su bloque");
  assert.deepEqual(ctx.view.forFinal(finalViewOptions()).recalled.map((r) => r.source), ["user_memory"]);
});
