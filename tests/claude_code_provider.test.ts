/**
 * Delegación a Claude Code (F4, doc de rediseño 03 tipo A): el proveedor `jarvis_agents` con un `claude` falso (`helpers/fake_claude.mjs`) y el flujo del motor por la
 * ruta `agents` (argumentos armados por código, aprobación por código con `status: done`, continuación por `pid`).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { briefOf, ClaudeCodeProvider, diffSnapshots, envelopeFlags, parseAgentOutput, snapshotDir } from "../src/tools/agents/claudeCodeProvider.ts";
import { readToolResult } from "../src/core/tools/result.ts";
import type { ToolProvider } from "../src/core/tools/provider.ts";
import { runNative } from "./helpers/native_flow.ts";

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "helpers", "fake_claude.mjs");

function provider(extra: Partial<ConstructorParameters<typeof ClaudeCodeProvider>[0]> = {}): ClaudeCodeProvider {
  return new ClaudeCodeProvider({ enabled: () => true, command: process.execPath, commandArgs: [FAKE], ...extra });
}

function tempDir(tag: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `jarvis-agent-${tag}-`));
}

const textOf = (r: Awaited<ReturnType<ToolProvider["callTool"]>>): string => readToolResult(r)?.text ?? "";
const dataOf = (r: Awaited<ReturnType<ToolProvider["callTool"]>>): Record<string, unknown> => (readToolResult(r)?.data ?? {}) as Record<string, unknown>;

test("sobre de capacidad: el permiso y la red se traducen a las herramientas permitidas del agente", () => {
  const read = envelopeFlags("read", false, "");
  assert.deepEqual(read, ["--allowedTools", "Read,Glob,Grep,LS", "--disallowedTools", "WebFetch,WebSearch"]);
  const edit = envelopeFlags("edit", false, "sonnet");
  assert.ok(edit.includes("--permission-mode") && edit.includes("acceptEdits"));
  assert.ok(edit[1].includes("Edit") && !edit[1].includes("Bash"));
  assert.deepEqual(edit.slice(-2), ["--model", "sonnet"]);
  const full = envelopeFlags("full", true, "");
  assert.ok(full[1].includes("Bash") && full[1].includes("WebFetch"));
  assert.equal(full.includes("--disallowedTools"), false);
});

test("encargo y salida: la plantilla lleva objetivo, pedido, hallazgos y rutas; la última línea JSON del agente da estado, informe y pregunta", () => {
  const brief = briefOf({ goal: "Arreglar el test", request: "arreglá el test de X", findings: [{ goal: "versión", finding: "Node 22" }], entities: [{ kind: "path", value: "C:\\p" }] });
  assert.match(brief, /GOAL: Arreglar el test/);
  assert.match(brief, /- versión => Node 22/);
  assert.match(brief, /- C:\\p/);
  const done = parseAgentOutput(JSON.stringify({ result: 'Hice X.\n{"status": "done", "summary": "Arreglé el test."}', session_id: "s" }));
  assert.deepEqual(done, { status: "done", summary: "Arreglé el test.", question: null, sessionId: "s" });
  const ask = parseAgentOutput(JSON.stringify({ result: '{"status": "needs_user", "summary": "", "question": "¿Cuál?"}', session_id: "s" }));
  assert.equal(ask.status, "needs_user");
  assert.equal(ask.question, "¿Cuál?");
  // Sin la línea JSON, el texto es el informe; vacío o con error, falló.
  assert.equal(parseAgentOutput(JSON.stringify({ result: "Solo texto." })).status, "done");
  assert.equal(parseAgentOutput(JSON.stringify({ result: "x", is_error: true })).status, "failed");
});

test("checkpoint: el diff de la carpeta lista lo agregado, cambiado y borrado (sin .git ni node_modules)", () => {
  const dir = tempDir("snap");
  try {
    fs.writeFileSync(path.join(dir, "a.txt"), "1");
    fs.writeFileSync(path.join(dir, "b.txt"), "1");
    fs.mkdirSync(path.join(dir, "node_modules"));
    const before = snapshotDir(dir);
    fs.writeFileSync(path.join(dir, "a.txt"), "22");
    fs.rmSync(path.join(dir, "b.txt"));
    fs.writeFileSync(path.join(dir, "c.txt"), "1");
    fs.writeFileSync(path.join(dir, "node_modules", "x.js"), "1");
    assert.deepEqual(diffSnapshots(before, snapshotDir(dir)), { added: ["c.txt"], modified: ["a.txt"], deleted: ["b.txt"] });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("proveedor: apagado o sin el comando no ofrece herramientas; con él, `claude_code`", async () => {
  assert.deepEqual(await provider({ enabled: () => false }).listTools(), []);
  assert.deepEqual(await provider({ command: path.join(os.tmpdir(), "no-existe-claude.exe"), commandArgs: [] }).listTools(), []);
  assert.deepEqual((await provider().listTools()).map((t) => t.name), ["claude_code"]);
});

test("proveedor: lanza en la carpeta con el sobre, sin los secretos, y devuelve `done` con los archivos cambiados", async () => {
  const dir = tempDir("done");
  const log = path.join(os.tmpdir(), `fake-claude-${process.pid}-${Date.now()}.log`);
  process.env.FAKE_CLAUDE_LOG = log;
  process.env.JARVIS_TEST_SECRET = "s3cr3t";
  try {
    const p = provider({ envRemove: ["JARVIS_TEST_SECRET"] });
    const r = await p.callTool("claude_code", { goal: "Crear el archivo", request: "creá hecho.txt", workdir: dir, permission: "edit", network: false, maxMinutes: 5 }, { taskId: "t1", timeoutMs: 20_000 });
    const text = textOf(r);
    assert.match(text, /^status: done · pid: \d+/);
    assert.match(text, /\+ hecho\.txt/);
    assert.match(text, /Creé hecho\.txt/);
    assert.equal(dataOf(r).state, "finished");
    const argv = JSON.parse(fs.readFileSync(log, "utf8").trim().split("\n")[0]) as string[];
    assert.ok(argv.includes("--allowedTools") && argv.includes("acceptEdits") && argv.includes("--disallowedTools"));
  } finally {
    delete process.env.FAKE_CLAUDE_LOG;
    delete process.env.JARVIS_TEST_SECRET;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(log, { force: true });
  }
});

test("proveedor: una carpeta que no existe, fuera de las permitidas o protegida no se delega", async () => {
  const dir = tempDir("guard");
  try {
    const missing = await provider().callTool("claude_code", { goal: "x", workdir: path.join(dir, "nope") }, { taskId: "t" });
    assert.match(textOf(missing), /does not exist/);
    const outside = await provider({ allowedDirectories: () => [path.join(os.homedir(), "otra")] }).callTool("claude_code", { goal: "x", workdir: dir }, { taskId: "t" });
    assert.match(textOf(outside), /outside the allowed/);
    const prot = await provider({ protectedDirs: () => [dir] }).callTool("claude_code", { goal: "x", workdir: dir }, { taskId: "t" });
    assert.match(textOf(prot), /protected folder/);
    const none = await provider().callTool("claude_code", { goal: "x", workdir: "" }, { taskId: "t" });
    assert.match(textOf(none), /No working folder/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("proveedor: un encargo largo vuelve `running` y se sigue con `{ pid }`; de otra tarea no se puede seguir", async () => {
  const dir = tempDir("SLOWLY");
  try {
    const p = provider();
    const first = await p.callTool("claude_code", { goal: "x", workdir: dir, entities: [{ kind: "path", value: dir }] }, { taskId: "t1", timeoutMs: 5_300 });
    // 5300 − 5000 de margen = 300 ms de espera: el falso tarda 1500.
    assert.match(textOf(first), /^status: running · pid: (\d+)/);
    const pid = Number(dataOf(first).pid);
    assert.match(textOf(await p.callTool("claude_code", { pid }, { taskId: "otra" })), /no delegated job/);
    const second = await p.callTool("claude_code", { pid }, { taskId: "t1", timeoutMs: 20_000 });
    assert.match(textOf(second), /^status: done/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("proveedor: el agente pregunta (`waiting_input`) y la respuesta sigue la misma sesión con `--resume`", async () => {
  const dir = tempDir("ASKME");
  try {
    const p = provider();
    const asked = await p.callTool("claude_code", { goal: "x", workdir: dir, entities: [{ kind: "path", value: dir }] }, { taskId: "t1", timeoutMs: 20_000 });
    assert.match(textOf(asked), /^status: waiting_input/);
    assert.equal(dataOf(asked).prompt, "¿Qué versión de Node uso?");
    const pid = Number(dataOf(asked).pid);
    const done = await p.callTool("claude_code", { pid, input: "la 22" }, { taskId: "t1", timeoutMs: 20_000 });
    assert.match(textOf(done), /^status: done/);
    assert.equal(fs.readFileSync(path.join(dir, "respuesta.txt"), "utf8"), "la 22");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("proveedor: si el agente dice que falló, es un error de la herramienta", async () => {
  const dir = tempDir("FAILNOW");
  try {
    const r = await provider().callTool("claude_code", { goal: "x", workdir: dir, entities: [{ kind: "path", value: dir }] }, { taskId: "t1", timeoutMs: 20_000 });
    assert.equal(r.isError, true);
    assert.match(textOf(r), /could not do it[\s\S]*Falta el compilador/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("motor: por la ruta `agents` los argumentos los arma el código, el lanzamiento se confirma y `status: done` se aprueba sin Decisión 4", async () => {
  const dir = tempDir("flow");
  try {
    const out = await runNative({ jarvis_agents: provider() }, dir, "agents", "claude_code", { workdir: dir });
    assert.equal(out.state, "completed");
    assert.equal(out.approvals, 1, "lanzar es rojo: lo confirma el usuario");
    assert.equal(out.verifies, 0);
    assert.deepEqual(out.calls.map((c) => [c.tool, c.status, c.verdict]), [["claude_code", "ok", "approved"]]);
    assert.equal(fs.existsSync(path.join(dir, "hecho.txt")), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("motor: el agente pregunta, el usuario responde y el encargo sigue sin otra confirmación", async () => {
  const dir = tempDir("ASKME");
  try {
    const out = await runNative({ jarvis_agents: provider() }, dir, "agents", "claude_code", { workdir: dir });
    assert.equal(out.state, "completed");
    assert.equal(out.approvals, 1);
    assert.deepEqual(out.calls.map((c) => [c.status, c.verdict]), [["waiting_input", null], ["ok", "approved"]]);
    // `runNative` responde «no» a toda pregunta.
    assert.equal(fs.readFileSync(path.join(dir, "respuesta.txt"), "utf8"), "no");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
