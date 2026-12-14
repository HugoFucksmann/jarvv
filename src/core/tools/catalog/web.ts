/**
 * Grupo `web` (proveedor nativo `jarvis_web`): buscar información, leer páginas y descargar archivos.
 *
 * `web_search` busca o lee las URLs dadas y devuelve fragmentos literales con su fuente y un estado. Por dentro usa `search` y `fetch` de Free Search (internas, abajo).
 * `no_data` (sin resultados o sin fragmentos relevantes) permite un reintento con otros argumentos (`retry_failed`).
 */

import { internalTool, tool, type ToolDefinition } from "./define.ts";
import { absolute, diskPath, existsAt, finding, namesCode, str, WEB_OUTPUT } from "./effects.ts";

export const WEB_TOOLS: readonly ToolDefinition[] = [
  tool({
    route: "web",
    name: "web_search",
    capability: "READ",
    prompt: {
      criterion: "Search the web, or read given URLs, and return the relevant passages.",
      params: {
        need: "A direct question, e.g. 'When was Node.js 22 released?' (not an instruction like 'find…'; never a URL). Max 300 characters.",
        urls: "Optional pages to read directly instead of searching (max 5, http or https).",
        freshness: "Only for time-sensitive needs: day, week, month or year.",
        domains: "Only if the user named a site: domains to restrict the search to (max 5).",
      },
    },
    behavior: { repeat: "retry_failed" },
    limits: { timeoutMs: 150_000 },
    effects: {
      output: WEB_OUTPUT,
      egress: true,
      // `found` trae fragmentos puntuados por el juez del buscador: hay datos. Si responden el ítem ya no lo da por hecho el código (rediseño F3b): lo decide el hallazgo,
      // que tiene que poder extraerse de los fragmentos (antes, una búsqueda `found` con resultados irrelevantes se aprobaba siempre).
      verify: { okWhen: /^\s*status:\s*found\b/i },
    },
  }),
  tool({
    route: "web",
    name: "download_file",
    capability: "DOWNLOAD",
    prompt: {
      criterion: "Download a file from an http(s) URL to disk.",
      params: {
        url: "http or https URL of the file.",
        destination: "Full path of the file to create (give destination or folder, not both).",
        folder: "Folder or alias (home, desktop, documents, downloads) to save into. Default: downloads.",
        filename: "File name to use with folder. Default: taken from the URL or the response.",
        overwrite: "Overwrite the file if it exists (default false).",
      },
    },
    limits: { timeoutMs: 65_000 },
    effects: {
      // Sin `destination` ni `filename`, el nombre del archivo sale de la respuesta: no se sabe antes qué ruta mirar.
      undo: (args) => {
        const destination = str(args.destination);
        const folder = str(args.folder);
        const filename = str(args.filename);
        const target = destination !== "" ? destination : folder !== "" && filename !== "" ? `${folder.replace(/[\\/]+$/, "")}\\${filename}` : "";
        if (target === "") return { targets: [], coverage: "manual", note: "el nombre del archivo sale de la respuesta" };
        return { targets: [{ kind: "path", path: target, role: "replace" }] };
      },
      tier: (args, c) => {
        // Baja contenido de internet al disco: nunca verde. Un destino que ya existe es sobrescribir (rojo); lo demás pasa por Decisión 3 estricta.
        const destination = str(args.destination);
        if (destination === "") return "yellow";
        const target = absolute(destination, c.canon);
        return target !== null && existsAt(c.disk, target, destination) ? "red" : "yellow";
      },
      disk: (args, disk) => {
        // Con un destino explícito se comprueba el archivo; con carpeta y nombre deducido el disco no dice cuál es: decide el modelo.
        const destination = diskPath(args.destination);
        if (destination === null) return null;
        return disk.exists(destination) && !disk.isDirectory(destination) && disk.size(destination) > 0 ? "met" : "unmet";
      },
      writes: "destination",
      egress: true,
      danger: (args) =>
        namesCode([str(args.destination), str(args.filename), str(args.url)])
          ? finding("sensitive", "download-executable", "Downloading an executable or a script brings code that is not verified.")
          : null,
    },
  }),

  // Internas de `web_search` (Free Search): `search` devuelve enlaces con extractos (es lo que usa `web_search`); `read_doc` lee un documento por ventanas; `fetch` descarga UNA URL como Markdown.
  internalTool({ server: "free_search", route: "web", name: "search", capability: "READ", behavior: { emptyIsError: true, repeat: "retry_failed" } }),
  internalTool({ server: "free_search", route: "web", name: "read_doc", capability: "READ", behavior: { repeat: "retry_failed" } }),
  internalTool({ server: "free_search", route: "web", name: "fetch", capability: "READ", behavior: { repeat: "retry_failed" } }),
];
