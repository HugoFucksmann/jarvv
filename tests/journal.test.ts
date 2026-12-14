/** Diario de deshacer (`src/core/journal/`, doc de rediseño 07): planear, capturar, sondear, deshacer con chequeo de conflicto y retención. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { EngineDeps } from "../src/core/contracts.ts";
import { create } from "../src/core/ctx/index.ts";
import { runTask } from "../src/core/engine/task/runTask.ts";
import { TaskRuntime } from "../src/core/engine/shared/runtime.ts";
import { captureUndo, JournalStore, planUndo, previewUndo, probePaths, undoEntries } from "../src/core/journal/index.ts";
import type { CaptureIO, UndoIO } from "../src/core/journal/index.ts";
import { createRefVault } from "../src/core/refs/refVault.ts";
import type { ToolProvider } from "../src/core/tools/provider.ts";
import { toolResult } from "../src/core/tools/result.ts";
import type { ProviderCallResult, ProviderTool } from "../src/core/types/provider.ts";
import { EMPTY_BLACKLIST, FAKE_DISK } from "./fixtures.ts";

function sandbox(): { dir: string; store: JournalStore; done: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-journal-"));
  return { dir, store: new JournalStore(path.join(dir, "journal")), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const NO_IO: CaptureIO & UndoIO = {
  callTool: async () => {
    throw new Error("sin herramientas en esta prueba");
  },
};

/** Planea, captura, ejecuta `run` (lo que haría la herramienta) y registra la entrada, como `runCall`. */
async function journaled(store: JournalStore, tool: string, args: Record<string, unknown>, run: () => void, io: CaptureIO = NO_IO, at = Date.now()): Promise<string> {
  const plan = planUndo(tool, args);
  assert.ok(plan !== null, `${tool} tiene algo que deshacer`);
  const captured = await captureUndo(store, plan, io);
  run();
  store.append({ id: captured.id, at, taskId: "t1", callId: "c1", tool, coverage: captured.coverage, inverse: captured.inverse, post: probePaths(captured.watch), summary: captured.summary, state: "active" });
  return captured.id;
}

test("escribir un archivo nuevo: deshacer lo borra", async () => {
  const { dir, store, done } = sandbox();
  try {
    const file = path.join(dir, "nuevo.txt");
    await journaled(store, "write_file", { path: file, content: "hola" }, () => fs.writeFileSync(file, "hola"));
    const [entry] = previewUndo(store, { taskId: "t1" });
    assert.equal(entry.coverage, "full");
    assert.match(entry.summary, /borrar .*nuevo\.txt/);
    const results = await undoEntries(store, { taskId: "t1" }, NO_IO);
    assert.equal(results[0].outcome, "undone");
    assert.equal(fs.existsSync(file), false);
    assert.equal(store.entries()[0].state, "undone", "queda en el log (auditoría)");
    assert.deepEqual(previewUndo(store, { taskId: "t1" }), [], "ya no se ofrece");
  } finally {
    done();
  }
});

test("sobrescribir y editar: deshacer restaura la copia previa; las copias se deduplican por contenido", async () => {
  const { dir, store, done } = sandbox();
  try {
    const file = path.join(dir, "notas.txt");
    fs.writeFileSync(file, "original");
    await journaled(store, "write_file", { path: file, content: "pisado" }, () => fs.writeFileSync(file, "pisado"));
    await journaled(store, "edit_file", { path: file, oldText: "pisado", newText: "editado" }, () => fs.writeFileSync(file, "editado"), NO_IO, Date.now() + 1);
    const results = await undoEntries(store, { taskId: "t1" }, NO_IO);
    assert.deepEqual(results.map((r) => r.outcome), ["undone", "undone"], "de la más nueva a la más vieja");
    assert.equal(fs.readFileSync(file, "utf8"), "original");
  } finally {
    done();
  }
});

test("conflicto: si el archivo cambió después de la tarea no se pisa a ciegas; `force` lo restaura igual", async () => {
  const { dir, store, done } = sandbox();
  try {
    const file = path.join(dir, "informe.md");
    fs.writeFileSync(file, "v1");
    await journaled(store, "write_file", { path: file, content: "v2" }, () => fs.writeFileSync(file, "v2"));
    fs.writeFileSync(file, "v3 del usuario");
    assert.match(previewUndo(store, { taskId: "t1" })[0].conflict ?? "", /cambió después/);
    const first = await undoEntries(store, { taskId: "t1" }, NO_IO);
    assert.equal(first[0].outcome, "conflict");
    assert.equal(fs.readFileSync(file, "utf8"), "v3 del usuario", "no se tocó");
    assert.equal(store.entries()[0].state, "conflict");
    const forced = await undoEntries(store, { taskId: "t1" }, NO_IO, { force: true });
    assert.equal(forced[0].outcome, "undone");
    assert.equal(fs.readFileSync(file, "utf8"), "v1");
  } finally {
    done();
  }
});

test("mover: deshacer lo devuelve y restaura lo que el destino pisó", async () => {
  const { dir, store, done } = sandbox();
  try {
    const from = path.join(dir, "a.txt");
    const to = path.join(dir, "sub", "b.txt");
    fs.writeFileSync(from, "A");
    fs.mkdirSync(path.dirname(to));
    fs.writeFileSync(to, "B previo");
    await journaled(store, "move_file", { items: [{ source: from, destination: to }], overwrite: true }, () => fs.renameSync(from, to));
    await undoEntries(store, { taskId: "t1" }, NO_IO);
    assert.equal(fs.readFileSync(from, "utf8"), "A");
    assert.equal(fs.readFileSync(to, "utf8"), "B previo");
  } finally {
    done();
  }
});

test("borrar una carpeta: deshacer la vuelve a crear desde la copia del diario", async () => {
  const { dir, store, done } = sandbox();
  try {
    const folder = path.join(dir, "fotos");
    fs.mkdirSync(path.join(folder, "2024"), { recursive: true });
    fs.writeFileSync(path.join(folder, "2024", "x.jpg"), "jpg");
    await journaled(store, "delete_file", { path: folder, recursive: true }, () => fs.rmSync(folder, { recursive: true }));
    await undoEntries(store, { taskId: "t1" }, NO_IO);
    assert.equal(fs.readFileSync(path.join(folder, "2024", "x.jpg"), "utf8"), "jpg");
  } finally {
    done();
  }
});

test("crear una carpeta: deshacer la borra solo si sigue vacía; si ya existía, no hay nada que deshacer", async () => {
  const { dir, store, done } = sandbox();
  try {
    const empty = path.join(dir, "vacia");
    await journaled(store, "create_folder", { path: empty }, () => fs.mkdirSync(empty));
    const used = path.join(dir, "usada");
    await journaled(store, "create_folder", { path: used }, () => fs.mkdirSync(used));
    fs.writeFileSync(path.join(used, "del-usuario.txt"), "x");
    await undoEntries(store, { taskId: "t1" }, NO_IO, { force: true });
    assert.equal(fs.existsSync(empty), false);
    assert.equal(fs.existsSync(path.join(used, "del-usuario.txt")), true, "lo que puso el usuario no se borra");

    const plan = planUndo("create_folder", { path: dir });
    const captured = await captureUndo(store, plan ?? { coverage: "full", targets: [] }, NO_IO);
    assert.deepEqual(captured.inverse, [], "la carpeta ya existía");
  } finally {
    done();
  }
});

test("ajustes y portapapeles: se lee el valor anterior con la herramienta y deshacer lo vuelve a poner", async () => {
  const { store, done } = sandbox();
  try {
    const calls: { tool: string; args: Record<string, unknown> }[] = [];
    const io: CaptureIO & UndoIO = {
      callTool: async (tool, args) => {
        calls.push({ tool, args: { ...args } });
        if (tool === "pc_settings" && args.action === "get") return toolResult({ text: "ok", raw: "ok", data: { state: "ok", value: 40 } });
        if (tool === "clipboard" && args.action === "read") return toolResult({ text: "ok", raw: "lo que tenía copiado", data: { state: "ok" } });
        return toolResult({ text: "ok", raw: "ok", data: { state: "ok" } });
      },
    };
    await journaled(store, "pc_settings", { setting: "brightness", action: "set", value: 80 }, () => undefined, io);
    await journaled(store, "clipboard", { action: "write", text: "nuevo" }, () => undefined, io, Date.now() + 1);
    assert.equal(planUndo("pc_settings", { setting: "brightness", action: "get" }), null, "leer no deja nada que deshacer");
    await undoEntries(store, { taskId: "t1" }, io);
    assert.deepEqual(calls.slice(-2), [
      { tool: "clipboard", args: { action: "write", text: "lo que tenía copiado" } },
      { tool: "pc_settings", args: { setting: "brightness", action: "set", value: 40 } },
    ]);
  } finally {
    done();
  }
});

test("cobertura: una ruta relativa deja la entrada parcial; un comando nunca promete completo; lo efímero y lo irreversible no se registran", () => {
  assert.equal(planUndo("write_file", { path: "notas.txt", content: "x" })?.coverage, "partial");
  assert.equal(planUndo("run_command", { command: "Set-Content C:\\x.txt hola" })?.coverage, "partial");
  assert.equal(planUndo("open_on_screen", { target: "notepad" }), null);
  assert.equal(planUndo("stop_process", { pid: 1 }), null);
  assert.equal(planUndo("download_file", { url: "https://x.example/a.zip" })?.coverage, "manual", "sin nombre de archivo no se sabe qué ruta mirar");
});

test("retención: vencen las entradas viejas y se borran sus copias", async () => {
  const { dir, store, done } = sandbox();
  try {
    const file = path.join(dir, "viejo.txt");
    fs.writeFileSync(file, "antes");
    await journaled(store, "write_file", { path: file, content: "después" }, () => fs.writeFileSync(file, "después"), NO_IO, 1_000);
    assert.ok(store.usage() > 0);
    assert.equal(store.prune(1_000 + 8 * 24 * 60 * 60 * 1000), 1);
    assert.equal(store.entries()[0].state, "expired");
    assert.equal(store.usage(), 0, "la copia se borró");
  } finally {
    done();
  }
});

// ───────────────────────── En el motor ─────────────────────────

const SCHEMA = { type: "object", properties: { path: { type: "string" }, content: { type: "string" }, mode: { type: "string" } } };
const writeTool: ProviderTool = { name: "write_file", description: "write_file", inputSchema: SCHEMA };

async function runWrite(
  store: JournalStore,
  dir: string,
  file: string,
  tool: { readonly writes: boolean; readonly fails: boolean } = { writes: true, fails: false },
): Promise<{ ctx: ReturnType<typeof create.context>; writes: number }> {
  let t = 1_700_000_000_000;
  const ctx = create.context({ id: "task_journal", request: `Escribí hola en ${file}`, mode: "reactive" }, { now: () => (t += 100), summaryMax: 2500, argsStringMax: 2000, factValueMax: 500, jsonMaxDepth: 6 });
  let writes = 0;
  const server: ToolProvider = {
    name: "jarvis_files_write",
    version: "t",
    listTools: async () => [writeTool],
    callTool: async (): Promise<ProviderCallResult> => {
      writes++;
      if (tool.writes) fs.writeFileSync(file, "hola");
      return tool.fails ? { content: [{ type: "text", text: "EIO: falló a mitad" }], isError: true } : { content: [{ type: "text", text: "ok" }] };
    },
    isConnected: () => true,
    reconnect: async () => undefined,
  };
  const runtime: TaskRuntime = new TaskRuntime({ onChange: (w) => w?.kind === "approval" && queueMicrotask(() => runtime.resolveApproval(w.request.id, true)) });
  const deps: EngineDeps = {
    registry: {
      getProvider: (n) => (n === "jarvis_files_write" ? server : undefined),
      getDiscoveredTools: async (n) => (n === "jarvis_files_write" ? [writeTool] : []),
      getUnavailableServers: () => ({}),
      validateToolExists: async () => true,
      notifyTaskEnd: async () => undefined,
    },
    decision: {
      chooseRoute: async () => ({ action: "route", route: "files_write", probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
      chooseTool: async () => ({ action: "tool", tool: writeTool, probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
      reviewArgs: async () => ({ review: "approved", probabilities: { approved: 1 }, rawInput: "", rawOutput: "" }),
      verifyResult: async () => ({ answers: { ok: 0.95, cumple: 0.95 }, rawInput: "", rawOutput: "" }),
      checkCompletion: async () => ({ requestComplete: 0.99, rawInput: "", rawOutput: "" }),
    },
    llm: {
      generatePendingFromView: async () => ({ pending: ctx.find("steps", {}).length === 0 ? ["Escribir hola"] : [], rawInput: "", rawOutput: "" }),
      generateReplaceFromView: async () => ({ replace: [], rawInput: "", rawOutput: "" }),
      generateArgumentsFromView: async () => ({ args: { path: file, content: "hola", mode: "rewrite" }, rawInput: "", rawOutput: "", timing: { start: 0, end: 0, durationMs: 0 } as never }),
      generateQuestion: async () => ({ question: "¿?", rawInput: "", rawOutput: "" }),
      generateFinalFromView: async () => ({ response: "Listo.", rawInput: "", rawOutput: "" }),
    },
    vault: createRefVault({ dir: path.join(dir, "refs") }),
    guardScope: { protectedDirs: [], relativeBases: [dir] },
    blacklist: EMPTY_BLACKLIST,
    environment: async () => ({ platform: "windows", home: dir }),
    autoMode: () => true,
    disk: FAKE_DISK,
    journal: store,
  };
  await runTask(ctx, runtime, deps);
  return { ctx, writes };
}

test("motor: una escritura queda con su entrada del diario (`calls[].undo`) y se puede deshacer", async () => {
  const { dir, store, done } = sandbox();
  try {
    const file = path.join(dir, "saludo.txt");
    fs.writeFileSync(file, "antes");
    const { ctx } = await runWrite(store, dir, file);
    const call = ctx.find("calls", {})[0];
    assert.ok(call?.undo, "la llamada apunta a su entrada");
    const entry = store.get(call.undo ?? "");
    assert.equal(entry?.callId, call.id);
    assert.equal(entry?.taskId, "task_journal");
    await undoEntries(store, { ids: [call.undo ?? ""] }, NO_IO);
    assert.equal(fs.readFileSync(file, "utf8"), "antes");
  } finally {
    done();
  }
});

test("motor: si no se puede guardar la copia, la escritura no se ejecuta (`tool_error`)", async () => {
  const { dir, done } = sandbox();
  try {
    class BrokenStore extends JournalStore {
      override putFile(): string {
        throw new Error("disco lleno");
      }
    }
    const file = path.join(dir, "importante.txt");
    fs.writeFileSync(file, "no tocar");
    const { ctx, writes } = await runWrite(new BrokenStore(path.join(dir, "journal")), dir, file);
    assert.equal(writes, 0, "la herramienta no se llamó");
    const call = ctx.find("calls", {})[0];
    assert.equal(call?.status, "tool_error");
    assert.match(call?.summary ?? "", /no se pudo guardar la copia para deshacer \(disco lleno\)/);
    assert.equal(fs.readFileSync(file, "utf8"), "no tocar");
  } finally {
    done();
  }
});

test("motor: una escritura que falla después de tocar el archivo deja su entrada (se puede deshacer); una que falla sin tocar nada, no", async () => {
  const { dir, store, done } = sandbox();
  try {
    const half = path.join(dir, "a-medias.txt");
    fs.writeFileSync(half, "antes");
    const broken = await runWrite(store, dir, half, { writes: true, fails: true });
    const first = broken.ctx.find("calls", {})[0];
    assert.equal(first?.status, "tool_error");
    assert.ok(first?.undo, "cambió algo aunque falló: hay entrada");
    await undoEntries(store, { ids: [first?.undo ?? ""] }, NO_IO);
    assert.equal(fs.readFileSync(half, "utf8"), "antes");

    const untouched = path.join(dir, "intacto.txt");
    fs.writeFileSync(untouched, "igual");
    const clean = await runWrite(new JournalStore(path.join(dir, "journal2")), dir, untouched, { writes: false, fails: true });
    assert.ok(clean.ctx.find("calls", {}).every((c) => c.undo === null), "falló sin cambiar nada: no hay nada que deshacer");
  } finally {
    done();
  }
});
