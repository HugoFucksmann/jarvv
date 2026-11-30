/** Pre-chequeo determinista: rechaza solo lo comprobable y, ante la duda, calla. El analizador de PowerShell se reemplaza por un doble. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { collectSources, normalizeText, REF_SOURCE_MAX_BYTES } from "../src/core/engine/call/precheck/sources.ts";
import { precheckCall } from "../src/core/engine/call/precheck/rules.ts";
import { unwrapPowerShellCommand } from "../src/core/engine/call/precheck/powershell.ts";
import type { CommandAnalyzer, PrecheckInput } from "../src/core/engine/call/precheck/types.ts";
import { buildContext, newContext } from "./fixtures.ts";

const environment = { platform: "windows" as const, home: "C:\\Users\\Ana", documents: "C:\\Users\\Ana\\Documents" };
const noAnalyzer: CommandAnalyzer = async () => null;

function input(over: Partial<PrecheckInput> & Pick<PrecheckInput, "tool" | "args">): PrecheckInput {
  return { kind: "read", sources: { text: normalizeText("lee C:\\Users\\Ana\\Documents\\informe.txt y https://sitio.com/a"), complete: true }, environment, ...over };
}

test("valores vacíos o N/A piden información (info_missing); un content vacío es válido", async () => {
  assert.equal((await precheckCall(input({ tool: "read_file", args: { path: "" } }), noAnalyzer))?.review, "info_missing");
  assert.equal((await precheckCall(input({ tool: "read_file", args: { path: "N/A" } }), noAnalyzer))?.review, "info_missing");
  assert.equal(await precheckCall(input({ tool: "write_file", kind: "write", args: { path: "C:\\Users\\Ana\\Documents\\vacio.txt", content: "" } }), noAnalyzer), null);
});

test("marcadores de posición se rechazan, pero no dentro de un texto que se escribe", async () => {
  const bad = await precheckCall(input({ tool: "fetch", args: { url: "https://example.com/x" } }), noAnalyzer);
  assert.equal(bad?.review, "args_invalid");
  assert.equal(await precheckCall(input({ tool: "write_file", kind: "write", args: { path: "C:\\Users\\Ana\\Documents\\n.txt", content: "usar <usuario> aquí" } }), noAnalyzer), null);
});

test("`TODO` solo es un marcador en mayúsculas y suelto: `todo` en español, en una URL o en `TODO.md` es un valor real", async () => {
  const url = "https://felloai.com/es/todo-lo-que-sabemos-sobre-google-gemini-4";
  const known = { text: normalizeText(`${url} C:\\Users\\Ana\\Documents\\TODO.md`), complete: true };
  assert.equal(await precheckCall(input({ tool: "fetch", args: { url }, sources: known }), noAnalyzer), null, "una URL con `todo` en el nombre no es un marcador");
  assert.equal(await precheckCall(input({ tool: "read_file", args: { path: "C:\\Users\\Ana\\Documents\\TODO.md" }, sources: known }), noAnalyzer), null, "`TODO.md` es un archivo");
  for (const value of ["TODO", "C:\\Users\\TODO\\a.txt", "https://sitio.com/TODO"]) {
    const key = value.startsWith("http") ? "url" : "path";
    const found = await precheckCall(input({ tool: key === "url" ? "fetch" : "read_file", args: { [key]: value } }), noAnalyzer);
    assert.equal(found?.review, "args_invalid", `${value} sí es un marcador`);
    assert.match(found?.reason ?? "", /placeholder/, `${value}: rechazado por la regla de marcadores, no por otra`);
  }
});

test("una ruta bajo la carpeta de otro usuario se rechaza; las carpetas del sistema no", async () => {
  const other = await precheckCall(input({ tool: "read_file", args: { path: "C:\\Users\\Pedro\\Documents\\informe.txt" } }), noAnalyzer);
  assert.equal(other?.review, "args_invalid");
  assert.match(other?.reason ?? "", /another user/);
  assert.equal(await precheckCall(input({ tool: "list_directory", args: { path: "C:\\Users\\Public" }, sources: { text: "c:/users/public", complete: true } }), noAnalyzer), null);
});

test("una ruta o URL de lectura que no aparece en nada de lo que la tarea sabe se rechaza", async () => {
  assert.equal((await precheckCall(input({ tool: "read_file", args: { path: "C:\\Datos\\inventado.txt" } }), noAnalyzer))?.review, "args_invalid");
  assert.equal((await precheckCall(input({ tool: "fetch", args: { url: "https://otro.com/b" } }), noAnalyzer))?.review, "args_invalid");
});

test("una ruta o URL con origen pasa (ruta completa, carpeta conocida o nombre de archivo)", async () => {
  assert.equal(await precheckCall(input({ tool: "read_file", args: { path: "C:\\Users\\Ana\\Documents\\informe.txt" } }), noAnalyzer), null);
  assert.equal(await precheckCall(input({ tool: "list_directory", args: { path: "C:\\Users\\Ana\\Documents" } }), noAnalyzer), null);
  assert.equal(await precheckCall(input({ tool: "read_file", args: { path: "D:\\copia\\informe.txt" } }), noAnalyzer), null);
  assert.equal(await precheckCall(input({ tool: "fetch", args: { url: "https://www.sitio.com/a/" } }), noAnalyzer), null);
});

test("si hay resultados guardados aparte (fuentes incompletas) no se rechaza por 'no aparece'", async () => {
  const sources = { text: "nada", complete: false };
  assert.equal(await precheckCall(input({ tool: "read_file", args: { path: "C:\\Datos\\otro.txt" }, sources }), noAnalyzer), null);
});

test("una escritura comprueba sus rutas de origen (source) y un destino fuera de las carpetas del usuario que no sale de ningún lado", async () => {
  assert.equal((await precheckCall(input({ tool: "write_file", kind: "write", args: { path: "C:\\Nuevo\\resumen.txt", content: "x" } }), noAnalyzer))?.review, "args_invalid");
  assert.equal(await precheckCall(input({ tool: "write_file", kind: "write", args: { path: "C:\\Users\\Ana\\Documents\\resumen.txt", content: "x" } }), noAnalyzer), null);
  assert.equal((await precheckCall(input({ tool: "move_file", kind: "write", args: { source: "C:\\Fantasma\\a.txt", destination: "C:\\Nuevo\\a.txt" } }), noAnalyzer))?.review, "args_invalid");
});

test("comandos en Windows: ruta Linux, sintaxis, comando inexistente y opciones estilo Linux", async () => {
  const run = (command: string, analyzer: CommandAnalyzer) => precheckCall(input({ tool: "run_command", kind: "write", args: { command } }), analyzer);
  assert.match((await run("cat /etc/hosts", noAnalyzer))?.reason ?? "", /Linux path/);
  assert.match((await run("Get-Process -", async () => ({ syntaxErrors: ["Missing argument"], commands: [] })))?.reason ?? "", /syntax error/);
  assert.match((await run("ps aux", async () => ({ syntaxErrors: [], commands: [{ name: "aux", kind: "None", dashOptions: [] }] })))?.reason ?? "", /does not exist/);
  assert.match((await run("ls -la", async () => ({ syntaxErrors: [], commands: [{ name: "ls", kind: "Alias", dashOptions: ["-la"] }] })))?.reason ?? "", /Linux-style options/);
  assert.equal(await run("Get-Process", async () => ({ syntaxErrors: [], commands: [{ name: "Get-Process", kind: "Cmdlet", dashOptions: [] }] })), null);
});

test("`$env:` con un nombre que no existe se rechaza; los estándar, los del proceso y los definidos en el propio comando pasan", async () => {
  // La regla solo juzga si la carpeta de inicio del entorno existe en esta PC.
  const real = { platform: "windows" as const, home: process.cwd(), documents: process.cwd() };
  const run = (command: string, env = real) => precheckCall(input({ tool: "run_command", kind: "read", args: { command }, environment: env }), noAnalyzer);

  const bad = await run("Get-ChildItem $env:desktop");
  assert.equal(bad?.review, "args_invalid");
  assert.match(bad?.reason ?? "", /\$env:desktop/);
  assert.equal((await run("Get-ChildItem ${env:Escritorio}"))?.review, "args_invalid");

  assert.equal(await run("Get-ChildItem $env:USERPROFILE\\Desktop"), null);
  assert.equal(await run("Get-ChildItem $env:LocalAppData"), null);
  assert.equal(await run("$env:MI_RUTA = 'C:\\Temp'; Get-ChildItem $env:MI_RUTA"), null, "definida en el mismo comando");
  assert.equal(await run("Get-ChildItem $env:desktop", environment), null, "sin disco real no se juzga");
});

test("si el analizador falla (null), el comando no se rechaza", async () => {
  assert.equal(await precheckCall(input({ tool: "run_command", kind: "write", args: { command: "Get-Process" } }), noAnalyzer), null);
});

test("unwrapPowerShellCommand extrae el texto interior de powershell -Command", () => {
  assert.equal(unwrapPowerShellCommand('powershell -NoProfile -Command "Get-Date"'), "Get-Date");
  assert.equal(unwrapPowerShellCommand("Get-Date"), null);
});

test("collectSources: solo lo ejecutado bien da origen, y una ref ilegible vuelve incompletas las fuentes", () => {
  const ctx = buildContext("running");
  const sources = collectSources(ctx);
  assert.ok(sources.text.includes("informes de ventas"), "el pedido es fuente");
  assert.ok(sources.text.includes("informe_ventas.txt"), "los args de una llamada ok son fuente");
  assert.ok(!sources.text.includes("no_existe.txt"), "los args de un intento fallido no lo son");
  assert.equal(sources.complete, false, "la ref del fixture no existe en disco");
});

test("collectSources: una ref mayor que REF_SOURCE_MAX_BYTES marca fuentes incompletas y evita falsos rechazos", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-ref-cap-"));
  try {
    const exactFile = path.join(dir, "exact.txt");
    const bigFile = path.join(dir, "big.txt");
    const prefixUrl = "https://primera.invalid/inicio";
    const tailUrl = "https://despues-del-tope.invalid/recurso";
    fs.writeFileSync(exactFile, prefixUrl.padEnd(REF_SOURCE_MAX_BYTES, "a"), "utf8");
    fs.writeFileSync(bigFile, `${"b".repeat(REF_SOURCE_MAX_BYTES)}\n${tailUrl}`, "utf8");

    const addRefCall = (where: string) => {
      const ctx = newContext("reactive");
      const s1 = ctx.apply({ op: "add", target: "steps", value: { instruction: "buscar" } }).ids[0];
      const ref = ctx.apply({ op: "add", target: "refs", value: { stepId: s1, label: "web_search", size: fs.statSync(where).size, where } }).ids[0];
      ctx.apply({ op: "add", target: "calls", value: { stepId: s1, route: "web", tool: "web_search", kind: "read", args: { need: "x" }, sig: "s", status: "ok", summary: "ok", ref } });
      return ctx;
    };

    const exactSources = collectSources(addRefCall(exactFile));
    assert.equal(exactSources.complete, true, "hasta REF_SOURCE_MAX_BYTES exacto sigue completo");
    assert.equal(await precheckCall(input({ tool: "fetch", args: { url: prefixUrl }, sources: exactSources }), noAnalyzer), null);
    assert.equal((await precheckCall(input({ tool: "fetch", args: { url: tailUrl }, sources: exactSources }), noAnalyzer))?.review, "args_invalid");

    const bigSources = collectSources(addRefCall(bigFile));
    assert.equal(bigSources.complete, false, "si la ref excede REF_SOURCE_MAX_BYTES, no es concluyente");
    assert.equal(await precheckCall(input({ tool: "fetch", args: { url: tailUrl }, sources: bigSources }), noAnalyzer), null, "no rechaza una URL que quedó más allá del tope");
    assert.equal((await precheckCall(input({ tool: "fetch", args: { url: "ftp://despues-del-tope.invalid/recurso" }, sources: bigSources }), noAnalyzer))?.review, "args_invalid", "las reglas de sintaxis siguen corriendo");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("collectSources: la respuesta larga del usuario (ref sin llamada, recortada en el hecho) es fuente; una ilegible o mayor al tope deja las fuentes incompletas", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-ref-orphan-"));
  try {
    const tailUrl = "https://despues-del-recorte.invalid/recurso";
    const answerFile = path.join(dir, "respuesta.txt");
    fs.writeFileSync(answerFile, `${"a".repeat(600)} ${tailUrl}`, "utf8");

    const withOrphan = (where: string, size: number) => {
      const ctx = newContext("reactive");
      const s1 = ctx.apply({ op: "add", target: "steps", value: { instruction: "abrir" } }).ids[0];
      ctx.apply({ op: "add", target: "refs", value: { stepId: s1, label: "answer_1", size, where } });
      return ctx;
    };

    const sources = collectSources(withOrphan(answerFile, fs.statSync(answerFile).size));
    assert.equal(sources.complete, true);
    assert.equal(await precheckCall(input({ tool: "fetch", args: { url: tailUrl }, sources }), noAnalyzer), null, "una URL que el usuario escribió pasado el recorte ya no se rechaza");
    assert.equal((await precheckCall(input({ tool: "fetch", args: { url: "https://otra.invalid/x" }, sources }), noAnalyzer))?.review, "args_invalid", "lo que no está en ningún lado se sigue rechazando");

    const missing = collectSources(withOrphan(path.join(dir, "no-existe.txt"), 1));
    assert.equal(missing.complete, false, "una ref sin llamada que ya no se puede leer vuelve incompleta la comprobación");

    const bigFile = path.join(dir, "grande.txt");
    fs.writeFileSync(bigFile, "b".repeat(REF_SOURCE_MAX_BYTES + 10), "utf8");
    assert.equal(collectSources(withOrphan(bigFile, REF_SOURCE_MAX_BYTES + 10)).complete, false, "una ref sin llamada mayor al tope vuelve incompleta la comprobación");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ───────────────────────── Destino de una escritura con origen ─────────────────────────

test("escritura: un destino fuera de las carpetas del usuario que no sale de ningún lado se rechaza; con origen o dentro de ENV, no", async () => {
  const write = (args: Record<string, unknown>, tool = "create_directory", request = "creá la carpeta backup") =>
    precheckCall(input({ tool, kind: "write", args, sources: { text: normalizeText(request), complete: true } }), noAnalyzer);

  // Inventados: no están en el pedido ni en ENV.
  for (const path of ["D:\\proyectos\\facturacion\\backup", "E:\\datos\\reportes\\Reportes", "F:\\trabajo\\clientes"]) {
    assert.equal((await write({ path }))?.review, "args_invalid", path);
  }
  assert.equal((await write({ source: "C:\\Users\\Ana\\Documents\\a.txt", destination: "D:\\archivo\\a.txt" }, "move_file", "mové C:\\Users\\Ana\\Documents\\a.txt"))?.review, "args_invalid", "destino de move_file");

  // Con origen o dentro de las carpetas del usuario: se aceptan.
  assert.equal(await write({ path: "C:\\Users\\Ana\\Documents\\backup" }), null, "dentro de ENV");
  assert.equal(await write({ path: "D:\\proyectos\\backup" }, "create_directory", "creá la carpeta D:\\proyectos\\backup"), null, "la ruta está en el pedido");
  assert.equal(await write({ path: "notas.txt", content: "x" }, "write_file", "guardá en notas.txt"), null, "una ruta relativa no se juzga");
  assert.equal(await write({ source: "C:\\Users\\Ana\\Documents\\a.txt", destination: "C:\\Users\\Ana\\Documents\\b.txt" }, "move_file", "renombrá a.txt"), null);
});

test("escritura: la comprobación del destino se omite si hay resultados guardados aparte (fuentes incompletas)", async () => {
  const finding = await precheckCall(input({ tool: "create_directory", kind: "write", args: { path: "D:\\x\\y" }, sources: { text: "x", complete: false } }), noAnalyzer);
  assert.equal(finding, null);
});

// ───────────────────────── Registro de reglas y validaciones nuevas ─────────────────────────

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseAnalyzerOutput } from "../src/core/engine/call/precheck/powershell.ts";
import { precheckRuleNames } from "../src/core/engine/call/precheck/rules.ts";

const BS = String.fromCharCode(92);
const win = (...parts: string[]): string => ["C:", "Users", "Ana", ...parts].join(BS);

test("registro: las reglas tienen nombre único y las existentes siguen en su orden", () => {
  const names = precheckRuleNames();
  for (const list of [names.call, names.value, names.source]) assert.equal(new Set(list).size, list.length, "nombres únicos");
  assert.deepEqual(names.value.slice(0, 4), ["empty-value", "na-value", "placeholder", "other-user-folder"], "las reglas anteriores primero: un caso que ya se rechazaba da la misma razón");
  assert.deepEqual(names.source, ["url-source", "write-destination-source", "read-path-source"]);
  assert.ok(names.call.indexOf("argument-values") < names.call.indexOf("command-analysis") && names.call.indexOf("command-analysis") < names.call.indexOf("argument-sources"));
});

test("url-syntax: un esquema que no es http(s) o una URL que no se puede analizar se rechaza antes de llegar a la herramienta", async () => {
  const run = (url: string) => precheckCall(input({ tool: "fetch", args: { url }, sources: { text: normalizeText(`lee ${url}`), complete: true } }), noAnalyzer);
  assert.match((await run("ftp://sitio.com/a"))?.reason ?? "", /Only http and https/);
  assert.match((await run("file:///C:/datos.txt"))?.reason ?? "", /Only http and https/);
  assert.match((await run("https://usuario:clave@sitio.com/a"))?.reason ?? "", /credentials/);
  assert.match((await run("https://sitio .com/a"))?.reason ?? "", /not a valid URL/);
  assert.equal(await run("https://sitio.com/a"), null);
  assert.equal(await run("sitio.com/a"), null, "sin esquema se acepta (la herramienta la normaliza)");
});

test("windows-invalid-path: caracteres que Windows no admite en una ruta", async () => {
  const write = (p: string, tool = "write_file") => precheckCall(input({ tool, kind: "write", args: { path: p, content: "x" }, sources: { text: "", complete: true } }), noAnalyzer);
  assert.match((await write(win("Documents", "a<b.txt")))?.reason ?? "", /does not allow/);
  assert.equal(await write(win("Documents", "nota.txt")), null);
  // Una lectura admite el comodín (lo juzga el origen, no esta regla).
  const read = await precheckCall(input({ tool: "read_file", args: { path: win("Documents", "informe*.txt") }, sources: { text: normalizeText(win("Documents", "informe*.txt")), complete: true } }), noAnalyzer);
  assert.equal(read, null);
});

test("analizador de PowerShell: el JSON de ConvertTo-Json (un elemento suelto, arreglos vacíos) se normaliza a arreglos", () => {
  const one = parseAnalyzerOutput(JSON.stringify({ syntaxErrors: "falta }", commands: { name: "Get-Item", kind: "Cmdlet", dashOptions: "--x" }, detectedPaths: "C:/a", unresolvablePaths: [] }));
  assert.deepEqual(one.syntaxErrors, ["falta }"]);
  assert.deepEqual(one.commands, [{ name: "Get-Item", kind: "Cmdlet", dashOptions: ["--x"] }]);
  assert.deepEqual(one.detectedPaths, ["C:/a"]);
  assert.equal(one.unresolvablePaths, undefined, "vacío = ausente");
  const none = parseAnalyzerOutput(JSON.stringify({ syntaxErrors: null, commands: null }));
  assert.deepEqual(none, { syntaxErrors: [], commands: [] });
  assert.throws(() => parseAnalyzerOutput("no es json"));
});

// ───────────────────────── `paths`: el arreglo de rutas de `read_multiple_files` se trata como rutas ─────────────────────────

test("`paths`: una ruta que no aparece en nada de lo que la tarea sabe se rechaza, aunque otra del arreglo sí aparezca", async () => {
  const ok = "C:\\Users\\Ana\\Documents\\informe.txt";
  const invented = "C:\\Datos\\inventado.txt";
  assert.equal(await precheckCall(input({ tool: "read_multiple_files", args: { paths: [ok] } }), noAnalyzer), null, "con origen pasa");
  const rejected = await precheckCall(input({ tool: "read_multiple_files", args: { paths: [ok, invented] } }), noAnalyzer);
  assert.equal(rejected?.review, "args_invalid");
  assert.match(rejected?.reason ?? "", /inventado\.txt/);
});

test("`paths`: marcador de posición, carpeta de otro usuario y carácter inválido de Windows se rechazan como en `path`", async () => {
  assert.equal((await precheckCall(input({ tool: "read_multiple_files", args: { paths: ["C:\\Users\\Ana\\Documents\\<archivo>.txt"] } }), noAnalyzer))?.review, "args_invalid", "marcador");
  const other = await precheckCall(input({ tool: "read_multiple_files", args: { paths: ["C:\\Users\\Pedro\\Documents\\informe.txt"] } }), noAnalyzer);
  assert.equal(other?.review, "args_invalid");
  assert.match(other?.reason ?? "", /another user/);
  assert.equal((await precheckCall(input({ tool: "read_multiple_files", args: { paths: ["C:\\Users\\Ana\\Documents\\a|b.txt"] } }), noAnalyzer))?.review, "args_invalid", "carácter inválido");
});

test("`paths`: un valor vacío del arreglo pide información; con las fuentes incompletas no se rechaza por 'no aparece'", async () => {
  assert.equal((await precheckCall(input({ tool: "read_multiple_files", args: { paths: ["C:\\Users\\Ana\\Documents\\informe.txt", ""] } }), noAnalyzer))?.review, "info_missing");
  const sources = { text: "nada", complete: false };
  assert.equal(await precheckCall(input({ tool: "read_multiple_files", args: { paths: ["C:\\Datos\\otro.txt"] }, sources }), noAnalyzer), null);
});

test("una URL inventada se rechaza diciendo cuáles conoce la tarea (con su escritura original); sin ninguna, manda a buscar sin `urls`", async () => {
  const known = "https://www.Booking.com/city/ar/Mendoza.es";
  const withKnown = { text: normalizeText(`busca hoteles ${known}`), complete: true, urls: [known] };
  const found = await precheckCall(input({ tool: "web_search", args: { urls: ["https://www.booking.com/destinationsplace/mendoza.html"] }, sources: withKnown }), noAnalyzer);
  assert.equal(found?.review, "args_invalid");
  assert.ok(found?.reason.includes(known), "lista la URL conocida tal como está escrita");
  assert.equal((await precheckCall(input({ tool: "web_search", args: { urls: [known] }, sources: withKnown }), noAnalyzer)), null, "una conocida pasa");

  const none = await precheckCall(input({ tool: "web_search", args: { urls: ["https://inventada.org/x"] }, sources: { text: "nada", complete: true } }), noAnalyzer);
  assert.match(none?.reason ?? "", /omit `urls`/);
});

test("collectSources junta las URLs de la solicitud y de los resultados, sin repetir", () => {
  const ctx = newContext("reactive");
  assert.deepEqual(collectSources(ctx, ["mirá https://a.org/x y https://a.org/x."]).urls, ["https://a.org/x"]);
});
