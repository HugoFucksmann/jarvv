/** El catálogo de herramientas (`src/core/tools/catalog/`): formato, validaciones y la vista que recibe el modelo (`applyDestination`). */

import assert from "node:assert/strict";
import { test } from "node:test";

import { MAX_PARAM_NOTE_CHARS, MAX_TOOL_DESC_CHARS } from "../src/core/types/limits.ts";
import { EXECUTABLE_ROUTES, ROUTE_SERVERS } from "../src/core/types/routes.ts";
import type { ExecutableRoute } from "../src/core/types/routes.ts";
import type { ProviderTool } from "../src/core/types/provider.ts";
import { internalTool, tool } from "../src/core/tools/catalog/define.ts";
import { CompositeProvider } from "../src/tools/composite.ts";
import { FilesReadProvider } from "../src/tools/files_read/filesReadProvider.ts";
import { FilesWriteProvider } from "../src/tools/files_write/filesWriteProvider.ts";
import { MultimediaProvider } from "../src/tools/multimedia/multimediaProvider.ts";
import { SystemProvider } from "../src/tools/system/systemProvider.ts";
import { TerminalProvider } from "../src/tools/terminal/terminalProvider.ts";
import { WebSearchProvider } from "../src/tools/web/webSearchProvider.ts";
import { applyDestination, argCapsOf, argsMax, derivedParamNote, getToolPolicy, isKnownTool, repeatPolicyOf, sortByCatalog, SYSTEM_TOOL_MANIFEST, timeoutOf } from "../src/core/tools/manifest.ts";

const base = { route: "files_read", name: "demo", capability: "FILE_READ", effects: { output: { integrity: "files", confidentiality: "private" } } } as const;

test("tool: deriva el servidor de la ruta y la política de la capacidad, y junta `params` y `notes` en una sola declaración", () => {
  const t = tool({ ...base, prompt: { criterion: "Demo.", params: { path: "Ruta.", limit: "Tope." } }, behavior: { repeat: "retry_failed", emptyIsError: true }, limits: { timeoutMs: 5, argCaps: { path: 10 } } });
  assert.equal(t.server, ROUTE_SERVERS.files_read);
  assert.equal(t.description, "Demo.");
  assert.deepEqual(t.params, ["path", "limit"]);
  assert.deepEqual(t.notes, { path: "Ruta.", limit: "Tope." });
  assert.deepEqual(t.policy, { capability: "FILE_READ", requiresApproval: false, mutates: false, emptyIsError: true, repeat: "retry_failed" });
  assert.equal(tool({ ...base, capability: "FILE_WRITE", prompt: { criterion: "x" }, effects: { tier: () => "yellow", disk: "none", undo: "none" } }).policy.requiresApproval, true);
  assert.equal(tool({ ...base, prompt: { criterion: "x" } }).params, undefined, "sin `params` se ofrecen todos los parámetros del proveedor");
});

test("tool: rechaza al declararse un criterio o una ayuda demasiado largos y un recorte para un parámetro que no se ofrece", () => {
  assert.throws(() => tool({ ...base, prompt: { criterion: "x".repeat(MAX_TOOL_DESC_CHARS + 1) } }), /criterio/);
  assert.throws(() => tool({ ...base, prompt: { criterion: "x", params: { a: "y".repeat(MAX_PARAM_NOTE_CHARS + 1) } } }), /ayuda/);
  assert.throws(() => tool({ ...base, prompt: { criterion: "x", params: { a: "ok" } }, limits: { argCaps: { b: 5 } } }), /no está en 'prompt.params'/);
  assert.throws(() => tool({ ...base, prompt: { criterion: "x" }, limits: { argCaps: { a: 0 } } }), /entero positivo/);
});

test("internalTool: tiene política pero no criterio ni parámetros, y no se ofrece al modelo", () => {
  const t = internalTool({ server: "free_search", route: "web", name: "fetch", capability: "READ", behavior: { repeat: "retry_failed" } });
  assert.equal(t.internal, true);
  assert.equal(t.description, undefined);
  assert.equal(t.policy.repeat, "retry_failed");
  assert.equal(isKnownTool("free_search", "fetch"), true);
});

test("catálogo: cada herramienta ofrecida tiene criterio dentro del tope y el servidor de su ruta; las internas no tienen criterio", () => {
  for (const d of SYSTEM_TOOL_MANIFEST) {
    if (d.internal === true) {
      assert.equal(d.description, undefined, d.name);
      continue;
    }
    assert.ok(d.description !== undefined && d.description.length > 0 && d.description.length <= MAX_TOOL_DESC_CHARS, d.name);
    assert.equal(d.server, ROUTE_SERVERS[d.route], d.name);
    for (const note of Object.values(d.notes ?? {})) assert.ok(note.length <= MAX_PARAM_NOTE_CHARS, d.name);
  }
  for (const route of EXECUTABLE_ROUTES) assert.ok(SYSTEM_TOOL_MANIFEST.some((d) => d.route === route && d.internal !== true), `${route} necesita al menos una herramienta`);
});

test("applyDestination: el criterio y la ayuda del catálogo sustituyen a los del proveedor, se restringen los parámetros y se conservan el nombre y el resto del esquema", () => {
  const served: ProviderTool[] = [
    {
      name: "read_file",
      description: "Texto del proveedor que el modelo no debe ver.",
      inputSchema: { type: "object", required: ["path"], properties: { path: { type: "string", description: "del proveedor" }, offset: { type: "integer" }, limit: { type: "integer" }, oculto: { type: "string" } } },
    },
    { name: "no_catalogada", description: "x", inputSchema: { type: "object", properties: {} } },
    { name: "list_folder", description: "y", inputSchema: { type: "object", properties: {} } },
  ];
  const offered = applyDestination("files_read", served);
  assert.deepEqual(offered.map((t) => t.name), ["read_file", "list_folder"], "lo que el catálogo no ofrece bajo esa ruta no pasa");
  const read = offered[0];
  assert.equal(read.description, SYSTEM_TOOL_MANIFEST.find((d) => d.name === "read_file")?.description);
  const props = read.inputSchema.properties as Record<string, { type?: string; description?: string }>;
  assert.deepEqual(Object.keys(props), ["path", "offset", "limit"], "el parámetro que el catálogo no ofrece se quita");
  assert.equal(props.path.type, "string", "lo demás del esquema se conserva");
  assert.equal(props.path.description, "Absolute file path or ~ relative path.");
  assert.equal(read.inputSchema.additionalProperties, false);
  assert.deepEqual(read.inputSchema.required, ["path"]);
});

test("consultas: política, repetición, plazo, recortes, orden y desconocidas coinciden con lo declarado", () => {
  assert.equal(getToolPolicy("jarvis_files_write", "write_file").requiresApproval, true);
  assert.equal(getToolPolicy("x", "no_existe").requiresApproval, true, "una herramienta no catalogada es sensible");
  assert.equal(repeatPolicyOf("jarvis_terminal", "run_command", { pid: 7 }), "allow");
  assert.equal(repeatPolicyOf("jarvis_terminal", "run_command", { command: "Remove-Item x" }), "strict");
  assert.equal(repeatPolicyOf("jarvis_files_read", "find_files", {}), "retry_failed");
  assert.equal(timeoutOf("jarvis_terminal", "run_command"), 315_000);
  assert.deepEqual(argCapsOf("jarvis_files_write", "edit_file"), { oldText: 2000, newText: 2000 });
  assert.equal(argsMax(300), 4000);
  assert.match(derivedParamNote("edit_file", "oldText") ?? "", /exact fragment/);
  const ordered = sortByCatalog("jarvis_terminal", [{ name: "run_command" }, { name: "inventada" }, { name: "system_info" }]);
  assert.deepEqual(ordered.map((t) => t.name), ["system_info", "run_command", "inventada"], "el orden del catálogo, y lo no catalogado al final");
});

test("proveedores nativos: su esquema no trae descripciones (el texto que lee el modelo es solo el del catálogo); no hay un solo texto sin dueño", async () => {
  const providers = [
    new FilesReadProvider(),
    new FilesWriteProvider(),
    new MultimediaProvider(),
    new WebSearchProvider(),
    new CompositeProvider("jarvis_terminal", "test", [new TerminalProvider({ platform: "win32" }), new SystemProvider()]),
  ];
  for (const provider of providers) {
    for (const t of await provider.listTools()) {
      assert.equal(t.description, undefined, `${t.name}: la descripción de la herramienta va en el catálogo`);
      for (const [param, prop] of Object.entries(t.inputSchema.properties ?? {})) {
        assert.equal((prop as { description?: string }).description, undefined, `${t.name}.${param}: la ayuda del parámetro va en el catálogo`);
      }
    }
  }
});

test("catálogo: lo que el modelo ve de cada herramienta ofrecida es siempre su criterio y la ayuda de cada parámetro de primer nivel", async () => {
  const providers: [ExecutableRoute, { listTools(): Promise<ProviderTool[]> }][] = [
    ["files_read", new FilesReadProvider()],
    ["files_write", new FilesWriteProvider()],
    ["multimedia", new MultimediaProvider()],
    ["web", new WebSearchProvider()],
    ["terminal", new CompositeProvider("jarvis_terminal", "test", [new TerminalProvider({ platform: "win32" }), new SystemProvider()])],
  ];
  for (const [route, provider] of providers) {
    for (const offered of applyDestination(route, await provider.listTools())) {
      assert.ok(offered.description !== undefined && offered.description.length > 0, `${offered.name}: sin criterio`);
      for (const [param, prop] of Object.entries(offered.inputSchema.properties ?? {})) {
        assert.ok(((prop as { description?: string }).description ?? "").length > 0, `${offered.name}.${param}: sin ayuda`);
      }
    }
  }
});
