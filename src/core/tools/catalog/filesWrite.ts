/**
 * Grupo `files_write` (proveedor nativo `jarvis_files_write`): crear, modificar, mover, borrar y convertir. Toda escritura tiene su regla de nivel, su poscondición y su destino
 * (`policy/tiers.ts`, `engine/call/postcondition.ts`, `tools/toolTargets.ts`).
 */

import { tool, type ToolDefinition } from "./define.ts";

export const FILES_WRITE_TOOLS: readonly ToolDefinition[] = [
  tool({
    route: "files_write",
    name: "write_file",
    capability: "FILE_WRITE",
    prompt: {
      criterion: "Create a text file or write content to it.",
      params: {
        path: "Absolute file path or ~ relative path.",
        content: "Text to write into the file.",
        mode: "'rewrite' (default) replaces the file, 'append' adds at the end, 'create_only' fails if the file exists.",
        createFolders: "Create missing parent folders (default false).",
      },
    },
    behavior: { composesFromReads: true },
    limits: { argCaps: { content: 4000 } },
  }),
  tool({
    route: "files_write",
    name: "edit_file",
    capability: "FILE_WRITE",
    prompt: {
      criterion: "Replace exact text inside an existing text file.",
      params: {
        path: "Existing text file path.",
        oldText: "Exact text fragment to replace (non-empty).",
        newText: "Replacement text (may be empty to remove oldText).",
        replaceAll: "Replace every occurrence instead of requiring a unique match (default false).",
        expectedReplacements: "Optional expected number of replacements (>= 1).",
      },
      derived: { oldText: "oldText must be an exact fragment that is already in the file, never empty. To add text without replacing any, use write_file with mode 'append' and only the new text." },
    },
    behavior: { composesFromReads: true },
    limits: { argCaps: { oldText: 2000, newText: 2000 } },
  }),
  tool({
    route: "files_write",
    name: "convert_file",
    capability: "FILE_WRITE",
    prompt: {
      criterion: "Convert or resize an image, audio or video file.",
      params: {
        source: "Existing source media file path.",
        destination: "Optional output file path. Default: next to the source with the new extension.",
        format: "Target format extension, e.g. 'webp', 'png', 'mp3', 'mp4'.",
        width: "Optional target width in pixels (images and video).",
        height: "Optional target height in pixels (images and video).",
        quality: "Optional output quality 1..100.",
        overwrite: "Overwrite the destination if it exists (default false).",
      },
    },
    limits: { timeoutMs: 65_000 },
  }),
  tool({
    route: "files_write",
    name: "create_folder",
    capability: "FILE_WRITE",
    prompt: { criterion: "Create a folder, including missing parent folders.", params: { path: "Absolute folder path or ~ relative path." } },
  }),
  tool({
    route: "files_write",
    name: "copy_file",
    capability: "FILE_WRITE",
    prompt: {
      criterion: "Copy a file or folder to a destination path.",
      params: {
        source: "Existing source file or folder path.",
        destination: "Target path of the copy (the full new path, not only the folder).",
        overwrite: "Overwrite the destination if it exists (default false).",
        recursive: "Copy folder contents recursively (default true).",
      },
    },
    limits: { timeoutMs: 35_000 },
  }),
  tool({
    route: "files_write",
    name: "move_file",
    capability: "FILE_WRITE",
    prompt: {
      criterion: "Move or rename files and folders, in batch.",
      params: {
        items: "List of { source, destination } pairs. The destination is the full new path, not only the folder.",
        overwrite: "Overwrite existing destinations (default false).",
      },
    },
    limits: { timeoutMs: 35_000 },
  }),
  tool({
    route: "files_write",
    name: "delete_file",
    capability: "FILE_WRITE",
    prompt: {
      criterion: "Delete a file or folder.",
      params: {
        path: "Existing file or folder path to delete.",
        recursive: "Required true to delete a non-empty folder (default false).",
        permanent: "Delete permanently instead of sending to the Recycle Bin (default false).",
      },
    },
    limits: { timeoutMs: 20_000 },
  }),
  tool({
    route: "files_write",
    name: "archive_files",
    capability: "FILE_WRITE",
    prompt: {
      criterion: "Compress files into a .zip file, or extract a .zip file.",
      params: {
        action: "'compress' or 'extract'.",
        sources: "Paths to compress (only with action 'compress').",
        source: ".zip archive to extract (only with action 'extract').",
        destination: "Output .zip file (compress) or target folder (extract).",
        overwrite: "Overwrite existing destination files (default false).",
        includeHidden: "Include dotfiles when compressing folders (default false).",
      },
    },
    limits: { timeoutMs: 35_000 },
  }),
];
