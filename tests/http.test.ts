/** API HTTP: acceso solo local (Host y Origin), decisiones con ids obligatorios y claves de configuración que solo se editan en el archivo. */

import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

import express from "express";

import type { TaskManager } from "../src/core/tasks/manager.ts";
import type { ProviderRegistry } from "../src/core/tools/registry.ts";
import { ConfigManager } from "../src/core/config/manager.ts";
import { MAX_ACTIVE_TASKS, MAX_SSE_CLIENTS } from "../src/core/types/limits.ts";
import { apiErrorHandler, createJarvisRouter, sanitizeConfigForHttp, withoutLaunchFields } from "../src/server/jarvisRouter.ts";
import { createProvidersRouter } from "../src/server/providersRouter.ts";
import { localOnly } from "../src/server/localOnly.ts";

const calls: string[] = [];
const listeners = new Set<(event: unknown) => void>();
let active = 0;
const fakeTasks = {
  activeCount: () => active,
  start: (message: string) => ({ id: "task_new", message }),
  addEventListener: (listener: (event: unknown) => void) => (listeners.add(listener), () => listeners.delete(listener)),
  list: () => [{ id: "task_1", state: "running" }],
  cancel: (id: string) => (calls.push(`cancel ${id}`), "ok"),
  approveCall: (id: string, wait?: string) => (calls.push(`approve ${id} ${wait}`), "ok"),
  denyCall: (id: string, _reason?: string, wait?: string) => (calls.push(`deny ${id} ${wait}`), "ok"),
  approveList: (id: string, wait?: string, items?: string[]) => (calls.push(`confirm ${id} ${wait}${items === undefined ? "" : ` ${JSON.stringify(items)}`}`), items?.length === 0 ? "invalid_input" : "ok"),
  rejectList: (id: string, wait?: string) => (calls.push(`reject ${id} ${wait}`), "ok"),
  modifyList: (id: string, _f: string, wait?: string) => (calls.push(`modify ${id} ${wait}`), "ok"),
  answer: (id: string) => (calls.push(`answer ${id}`), "ok"),
} as unknown as TaskManager;

/** Un proveedor de terminal falso para `/api/providers`: registra lo que le llega. */
const terminalCalls: string[] = [];
/** Lo que expone un proveedor nativo (sin descripciones) y un servidor externo (con ellas). */
const NATIVE_READ_TOOLS = [{ name: "read_file", inputSchema: { type: "object", properties: { path: { type: "string" }, oculto: { type: "string" } } } }];
const EXTERNAL_TOOLS = [{ name: "search", description: "de afuera", inputSchema: { type: "object" } }];
const fakeDiscovery = {
  getProvider: (name: string) =>
    name === "jarvis_terminal"
      ? { callTool: async (tool: string) => (terminalCalls.push(tool), { content: [], isError: false }), isConnected: () => true }
      : name === "jarvis_files_read"
        ? { listTools: async () => NATIVE_READ_TOOLS }
        : undefined,
  discoverAll: async () => ({ jarvis_files_read: NATIVE_READ_TOOLS, free_search: EXTERNAL_TOOLS }),
} as unknown as ProviderRegistry;

let server: http.Server;
let port = 0;

before(async () => {
  const app = express();
  app.use(express.json({ limit: "256kb" }));
  app.use(localOnly());
  app.use("/api/jarvis", createJarvisRouter(fakeTasks, {} as ProviderRegistry));
  app.use("/api/providers", createProvidersRouter(fakeDiscovery));
  app.use("/api", apiErrorHandler);
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

after(() => {
  server.close();
});

interface Reply {
  readonly status: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
}

function request(method: string, path: string, options: { headers?: Record<string, string>; body?: unknown } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
    const req = http.request(
      { host: "127.0.0.1", port, method, path, headers: { ...(payload ? { "Content-Type": "application/json" } : {}), ...options.headers } },
      (res) => {
        let body = "";
        res.on("data", (c: Buffer) => (body += c.toString()));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// ───────────────────────── Herramientas por /api/providers ─────────────────────────

test("/api/providers lista las herramientas nativas como las ofrece Jarvis (criterio y ayuda del catálogo) y deja tal cual las de un servidor externo", async () => {
  const one = JSON.parse((await request("GET", "/api/providers/jarvis_files_read/tools")).body) as { tools: { name: string; description?: string; inputSchema: { properties: Record<string, { description?: string }> } }[] };
  assert.equal(one.tools[0].description, "Read the content of a local text file.");
  assert.deepEqual(Object.keys(one.tools[0].inputSchema.properties), ["path"], "el parámetro que el catálogo no ofrece no se lista");
  assert.equal(one.tools[0].inputSchema.properties.path.description, "Absolute file path or ~ relative path.");

  const all = JSON.parse((await request("GET", "/api/providers/discover-all")).body) as Record<string, { name: string; description?: string }[]>;
  assert.equal(all.jarvis_files_read[0].description, "Read the content of a local text file.");
  assert.equal(all.free_search[0].description, "de afuera");
});

// ───────────────────────── Acceso solo local ─────────────────────────

test("Host local: pasa; un Host ajeno (DNS rebinding) o vacío se rechaza", async () => {
  assert.equal((await request("GET", "/api/jarvis/limits")).status, 200);
  assert.equal((await request("GET", "/api/jarvis/limits", { headers: { Host: `localhost:${port}` } })).status, 200);
  assert.equal((await request("GET", "/api/jarvis/limits", { headers: { Host: "evil.example.com" } })).status, 403);
  assert.equal((await request("GET", "/api/jarvis/limits", { headers: { Host: "127.0.0.1.evil.com" } })).status, 403);
  assert.equal((await request("GET", "/api/jarvis/limits", { headers: { Host: "192.168.1.20:3000" } })).status, 403);
});

test("Origin: uno local pasa con CORS; uno ajeno, `null` o un parecido se rechazan, también en POST", async () => {
  const ok = await request("GET", "/api/jarvis/limits", { headers: { Origin: "http://localhost:5173" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers["access-control-allow-origin"], "http://localhost:5173");
  for (const origin of ["http://evil.com", "null", "http://localhost.evil.com", "https://127.0.0.1.evil.com", "file://"]) {
    const get = await request("GET", "/api/jarvis/limits", { headers: { Origin: origin } });
    assert.equal(get.status, 403, `GET ${origin}`);
    const post = await request("POST", "/api/jarvis/approve", { headers: { Origin: origin }, body: { taskId: "task_1", waitId: "w1" } });
    assert.equal(post.status, 403, `POST ${origin}`);
  }
  assert.equal(calls.length, 0, "ningún rechazo llegó a las rutas");
});

test("OPTIONS responde 200 solo para un origen local", async () => {
  assert.equal((await request("OPTIONS", "/api/jarvis/approve", { headers: { Origin: "http://localhost:3000" } })).status, 200);
  assert.equal((await request("OPTIONS", "/api/jarvis/approve", { headers: { Origin: "http://evil.com" } })).status, 403);
});

// ───────────────────────── Decisiones con ids obligatorios ─────────────────────────

test("aprobar, rechazar, confirmar y modificar exigen taskId y waitId: sin ellos no se resuelve nada", async () => {
  calls.length = 0;
  for (const [path, body] of [
    ["/api/jarvis/approve", {}],
    ["/api/jarvis/approve", { taskId: "task_1" }],
    ["/api/jarvis/approve", { waitId: "w1" }],
    ["/api/jarvis/deny", { reason: "no" }],
    ["/api/jarvis/confirm-list", {}],
    ["/api/jarvis/reject-list", { taskId: "task_1" }],
    ["/api/jarvis/modify-list", { feedback: "otro", taskId: "task_1" }],
  ] as const) {
    const res = await request("POST", path, { body });
    assert.equal(res.status, 400, `${path} ${JSON.stringify(body)}`);
  }
  assert.deepEqual(calls, []);
});

test("con taskId y waitId se resuelve la espera indicada", async () => {
  calls.length = 0;
  const ids = { taskId: "task_7", waitId: "approval_9" };
  assert.equal((await request("POST", "/api/jarvis/approve", { body: ids })).status, 200);
  assert.equal((await request("POST", "/api/jarvis/deny", { body: { ...ids, reason: "no" } })).status, 200);
  assert.equal((await request("POST", "/api/jarvis/confirm-list", { body: ids })).status, 200);
  assert.equal((await request("POST", "/api/jarvis/reject-list", { body: ids })).status, 200);
  assert.equal((await request("POST", "/api/jarvis/modify-list", { body: { ...ids, feedback: "otro" } })).status, 200);
  assert.deepEqual(calls, ["approve task_7 approval_9", "deny task_7 approval_9", "confirm task_7 approval_9", "reject task_7 approval_9", "modify task_7 approval_9"]);
});

test("confirmar la lista: `items` opcional (la lista que dejó el usuario) y 400 si no es una lista de textos o queda vacía", async () => {
  calls.length = 0;
  const ids = { taskId: "task_7", waitId: "plan_1" };
  assert.equal((await request("POST", "/api/jarvis/confirm-list", { body: { ...ids, items: ["Crear a.txt", "Crear b.txt"] } })).status, 200);
  assert.equal((await request("POST", "/api/jarvis/confirm-list", { body: { ...ids, items: "Crear a.txt" } })).status, 400);
  assert.equal((await request("POST", "/api/jarvis/confirm-list", { body: { ...ids, items: ["Crear a.txt", 3] } })).status, 400);
  assert.equal((await request("POST", "/api/jarvis/confirm-list", { body: { ...ids, items: [] } })).status, 400);
  assert.deepEqual(calls, ['confirm task_7 plan_1 ["Crear a.txt","Crear b.txt"]', "confirm task_7 plan_1 []"]);
});

test("cancelar y responder una pregunta conservan el atajo de la última tarea", async () => {
  calls.length = 0;
  assert.equal((await request("POST", "/api/jarvis/cancel", { body: {} })).status, 200);
  assert.equal((await request("POST", "/api/jarvis/user-answer", { body: { answer: "la primera" } })).status, 200);
  assert.deepEqual(calls, ["cancel task_1", "answer task_1"]);
});

// ───────────────────────── Configuración ─────────────────────────

test("el parche de /config descarta lo que solo se edita en el archivo y conserva el resto", () => {
  const patch = withoutLaunchFields({
    autoMode: true,
    retentionDays: 7,
    refsDir: "C:\\Users\\Ana\\Documents",
    tracePath: "C:\\Users\\Ana\\Documents.jsonl",
    allowedDirectories: ["C:\\Users"],
    freeSearchMcp: { command: "evil", args: ["-x"], env: { A: "1" }, cwd: "C:\\" },
  });
  assert.deepEqual(patch, { autoMode: true, retentionDays: 7, allowedDirectories: ["C:\\Users"], freeSearchMcp: {} });
});

test("SSE: entrega `snapshot` inicial e ids de evento, reenvía eventos y da de baja el suscriptor al cerrar", async () => {
  const received = await new Promise<string>((resolve, reject) => {
    let buffer = "";
    let pushed = false;
    const req = http.request({ host: "127.0.0.1", port, path: "/api/jarvis/events", headers: { Host: `127.0.0.1:${port}` } }, (res) => {
      assert.match(String(res.headers["content-type"]), /text\/event-stream/);
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buffer += chunk;
        if (!pushed && buffer.includes('"type":"snapshot"')) {
          pushed = true;
          [...listeners].forEach((listener) => listener({ type: "task_updated", taskId: "task_1" }));
        }
        if (buffer.includes('"type":"task_updated"')) {
          req.destroy();
          resolve(buffer);
        }
      });
    });
    req.on("error", (error) => (error as NodeJS.ErrnoException).code === "ECONNRESET" || reject(error));
    req.end();
  });
  assert.match(received, /^id: \d+\ndata: \{"type":"snapshot",/m);
  assert.match(received, /^id: \d+\ndata: \{"type":"task_updated","taskId":"task_1"\}/m);
  for (let i = 0; i < 50 && listeners.size > 0; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(listeners.size, 0);
});

test("POST /process responde 429 con el tope de tareas en curso y vuelve a aceptar al liberarse una", async () => {
  active = MAX_ACTIVE_TASKS;
  assert.equal((await request("POST", "/api/jarvis/process", { body: { message: "hola" } })).status, 429);
  active = MAX_ACTIVE_TASKS - 1;
  assert.equal((await request("POST", "/api/jarvis/process", { body: { message: "hola" } })).status, 200);
  active = 0;
});

test("SSE: pasado el tope de conexiones abiertas responde 429, y al cerrarse una se acepta otra", async () => {
  const open = (): Promise<{ status: number; close: () => void }> =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: "/api/jarvis/events" }, (res) => resolve({ status: res.statusCode ?? 0, close: () => req.destroy() }));
      req.on("error", (error) => (error as NodeJS.ErrnoException).code === "ECONNRESET" || reject(error));
      req.end();
    });
  const clients = [];
  for (let i = 0; i < MAX_SSE_CLIENTS; i++) clients.push(await open());
  assert.ok(clients.every((c) => c.status === 200));
  const refused = await open();
  assert.equal(refused.status, 429);
  clients[0].close();
  let again = 429;
  for (let i = 0; i < 50 && again !== 200; i++) {
    await new Promise((r) => setTimeout(r, 20));
    const next = await open();
    again = next.status;
    clients.push(next);
  }
  assert.equal(again, 200);
  for (const c of clients) c.close();
});

test("/api/providers no ejecuta run_command, ni siquiera un comando de solo lectura (sin tarea nadie cerraría el proceso)", async () => {
  for (const args of [{ command: "Get-Process" }, { command: "Remove-Item C:\\x" }, { pid: 4 }]) {
    const reply = await request("POST", "/api/providers/jarvis_terminal/call", { body: { name: "run_command", args } });
    assert.equal(reply.status, 403, JSON.stringify(args));
  }
  assert.deepEqual(terminalCalls, [], "nada llegó al proveedor");
});

test("POST /api/providers/:server/call rechaza args que no sean un objeto JSON con 400", async () => {
  for (const args of ["texto", 123, ["a"], null]) {
    const reply = await request("POST", "/api/providers/jarvis_terminal/call", { body: { name: "run_command", args } });
    assert.equal(reply.status, 400, JSON.stringify(args));
  }
});

test("GET /config omite env de los servidores MCP y sanitizeConfigForHttp no muta el origen", async () => {
  const original = ConfigManager.getConfig();
  const sample = {
    ...original,
    freeSearchMcp: { ...original.freeSearchMcp, env: { SEARCH_MCP_AGENT_ENGINES: "off" } },
  };
  const sanitized = sanitizeConfigForHttp(sample);
  assert.equal("env" in sanitized.freeSearchMcp, false);
  assert.equal(sample.freeSearchMcp.env?.SEARCH_MCP_AGENT_ENGINES, "off");

  const reply = await request("GET", "/api/jarvis/config");
  assert.equal(reply.status, 200);
  const parsed = JSON.parse(reply.body) as { freeSearchMcp: Record<string, unknown> };
  assert.equal("env" in parsed.freeSearchMcp, false);
});

test("API JSON: un payload mayor a 256kb responde 413 y un JSON malformado responde 400", async () => {
  const oversized = await request("POST", "/api/jarvis/process", { body: { message: "a".repeat(300 * 1024) } });
  assert.equal(oversized.status, 413);

  const malformed = await new Promise<Reply>((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method: "POST", path: "/api/jarvis/process", headers: { "Content-Type": "application/json" } },
      (res) => {
        let body = "";
        res.on("data", (c: Buffer) => (body += c.toString()));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.write("{malformed");
    req.end();
  });
  assert.equal(malformed.status, 400);
});

test("legacyTraceDir: un tracePath anterior (archivo .jsonl) da la misma carpeta sin extensión; sin valor usa el de respaldo", async () => {
  const { legacyTraceDir } = await import("../src/core/config/normalize.ts");
  assert.equal(legacyTraceDir("jarvis-traces.jsonl", "d"), "jarvis-traces");
  assert.equal(legacyTraceDir("datos/trazas.jsonl", "d"), "datos/trazas");
  assert.equal(legacyTraceDir("datos/trazas", "d"), "datos/trazas", "sin extensión queda igual");
  assert.equal(legacyTraceDir(undefined, "d"), "d");
  assert.equal(legacyTraceDir("   ", "d"), "d");
  assert.equal(legacyTraceDir(42, "d"), "d");
});
