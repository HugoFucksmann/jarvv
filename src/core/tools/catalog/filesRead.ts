/**
 * Grupo `files_read` (proveedor nativo `jarvis_files_read`): encontrar, listar y leer. Solo lectura, sin confirmación; los límites de cada tool están en su módulo (`src/tools/files_read/`).
 */

import { tool, type ToolDefinition } from "./define.ts";
import { FILES_OUTPUT, HISTORY_OUTPUT } from "./effects.ts";

export const FILES_READ_TOOLS: readonly ToolDefinition[] = [
  tool({
    route: "files_read",
    name: "find_files",
    capability: "FILE_READ",
    prompt: {
      criterion: "Find files and folders by name.",
      params: {
        pattern: "Name or text to match. Without * or ?, matches substring (case-insensitive). With * or ?, matches full name. Use | for alternatives (e.g. *.csv|*.json). Plain wildcards only, no regex.",
        path: "Folder to search in. Default: user home. Accepts aliases (home, desktop, documents, downloads) or an absolute path.",
        type: "Entry type to find: 'file', 'folder', or 'any' (default 'any').",
        maxResults: "Maximum results to return (default 50, max 200).",
      },
    },
    behavior: { repeat: "retry_failed" },
    limits: { timeoutMs: 15_000 },
    effects: { output: FILES_OUTPUT },
  }),
  tool({
    route: "files_read",
    name: "list_folder",
    capability: "FILE_READ",
    prompt: {
      criterion: "List a folder with type, size and date, sorted and filtered by extension.",
      params: {
        path: "Folder to list. Accepts aliases (home, desktop, documents, downloads) or an absolute path.",
        sortBy: "Sort field: 'name' (default), 'size', or 'modified'.",
        order: "Sort order: 'asc' or 'desc'. Default is 'asc' for name, 'desc' for size and modified.",
        type: "Entry type filter: 'file', 'folder', or 'any' (default 'any').",
        extensions: 'Optional list of file extensions without dots, e.g. ["csv", "json"].',
        depth: "Subfolder depth to traverse (integer >= 1; default 1, max 3).",
        limit: "Maximum entries to show (default 100, max 500).",
        includeHidden: "Include hidden files and dotfiles (default false).",
      },
    },
    behavior: { repeat: "retry_failed" },
    limits: { timeoutMs: 10_000 },
    effects: { output: FILES_OUTPUT, verify: { okIsData: true } },
  }),
  tool({
    route: "files_read",
    name: "search_content",
    capability: "FILE_READ",
    prompt: {
      criterion: "Search for text inside files under a folder.",
      params: {
        query: "Text to search for (a regular expression only if regex is true).",
        path: "Folder or file to search in. Default: user home. Accepts aliases (home, desktop, documents, downloads) or an absolute path.",
        filePattern: "Optional file name wildcard filter, e.g. '*.ts|*.json'.",
        regex: "Interpret query as a regular expression (default false).",
        caseSensitive: "Case-sensitive search (default false).",
        maxResults: "Maximum matches to return (default 50).",
      },
    },
    behavior: { repeat: "retry_failed" },
    limits: { timeoutMs: 15_000 },
    effects: { output: FILES_OUTPUT },
  }),
  tool({
    route: "files_read",
    name: "read_file",
    capability: "FILE_READ",
    prompt: {
      criterion: "Read the content of a local text file.",
      params: {
        path: "Absolute file path or ~ relative path.",
        offset: "1-based first line to read (default 1).",
        limit: "Maximum lines to read (default 200, max 2000).",
      },
    },
    behavior: { emptyIsError: true },
    limits: { timeoutMs: 15_000 },
    effects: { output: FILES_OUTPUT, verify: { okIsData: true } },
  }),
  // Memoria episódica (doc de rediseño 06 §5): qué hizo JARVIS en tareas anteriores. Se consulta cuando hace falta; nunca se inyecta.
  tool({
    route: "files_read",
    name: "recall_history",
    capability: "FILE_READ",
    prompt: {
      criterion: "Past tasks: what the user asked or JARVIS did before, even about a folder.",
      params: {
        query: "Words to look for in past requests, answers, files and links.",
        from: "Earliest date, YYYY-MM-DD (optional).",
        to: "Latest date, YYYY-MM-DD (optional).",
        kind: "Only tasks that touched this kind of thing (optional).",
        limit: "Maximum tasks to return (default 5, max 20).",
      },
    },
    limits: { timeoutMs: 5_000 },
    effects: { output: HISTORY_OUTPUT, verify: { okIsData: true } },
  }),
];
