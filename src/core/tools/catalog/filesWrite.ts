/**
 * Grupo `files_write` (proveedor nativo `jarvis_files_write`): crear, modificar, mover, borrar y convertir. Toda escritura declara sus efectos junto a su entrada: su regla de
 * nivel de aprobación (`tier`), qué deja en el disco y cómo se comprueba (`disk`), qué argumento nombra lo que escribe (`writes`) y, si corresponde, su regla de peligro (`danger`).
 */

import { classify } from "../../policy/commandRules.ts";
import { tool, type ToolDefinition } from "./define.ts";
import { absolute, convertDestination, diskPath, existsAt, finding, movePairs, newTargetTier, str, undoFolder, undoMove, undoReplace, underUserFolder, USER_ALIASES, writesCode } from "./effects.ts";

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
    effects: {
      undo: undoReplace("path"),
      tier: (args, c) => {
        const raw = str(args.path);
        const file = absolute(args.path, c.canon);
        if (file === null || !underUserFolder(file, c.env, c.canon)) return "yellow";
        if (!existsAt(c.disk, file, raw)) return newTargetTier(raw, c, args.createFolders === true);
        if (args.mode === "create_only") return "yellow"; // la herramienta se niega a pisar: no hay nada que confirmar
        return args.mode === "append" ? "yellow" : "red"; // agregar es amarillo; reescribir un archivo que existe es sobrescribir
      },
      disk: (args, disk) => {
        const file = diskPath(args.path);
        if (file === null) return null;
        if (!disk.exists(file) || disk.isDirectory(file)) return "unmet";
        // Con texto para escribir, un archivo vacío no es lo pedido (no se compara el tamaño exacto: la herramienta puede normalizar saltos de línea).
        // En modo `append` el archivo ya podía existir: solo se mira que exista.
        if (args.mode !== "append" && typeof args.content === "string" && args.content !== "" && disk.size(file) === 0) return "unmet";
        return "met";
      },
      writes: "path",
      danger: writesCode({ pathIsTarget: true }),
    },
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
    effects: {
      undo: undoReplace("path"),
      tier: () => "yellow", // edita lo que existe: nunca verde; la herramienta exige una coincidencia única
      disk: (args, disk) => {
        const file = diskPath(args.path);
        if (file === null) return null;
        return disk.exists(file) && !disk.isDirectory(file) ? "met" : "unmet"; // el disco no dice qué texto cambió: solo que el archivo sigue ahí
      },
      writes: "path",
      danger: writesCode({ pathIsTarget: true }),
    },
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
    effects: {
      undo: (args) => {
        const destination = convertDestination(args);
        return destination === "" ? null : { targets: [{ kind: "path", path: destination, role: "replace" }] };
      },
      tier: (args, c) => {
        const source = absolute(args.source, c.canon);
        if (source === null || !underUserFolder(source, c.env, c.canon)) return "yellow";
        const destination = convertDestination(args);
        return destination === "" ? "yellow" : newTargetTier(destination, c);
      },
      disk: (args, disk) => {
        const destination = diskPath(convertDestination(args));
        if (destination === null) return null;
        return disk.exists(destination) && !disk.isDirectory(destination) ? "met" : "unmet";
      },
      writes: "destination",
      danger: writesCode({ convertFormat: true }),
    },
  }),
  tool({
    route: "files_write",
    name: "create_folder",
    capability: "FILE_WRITE",
    prompt: { criterion: "Create a folder, including missing parent folders.", params: { path: "Absolute folder path or ~ relative path." } },
    effects: {
      undo: undoFolder("path"),
      tier: (args, c) => {
        const dir = absolute(args.path, c.canon);
        return dir !== null && underUserFolder(dir, c.env, c.canon) ? "green" : "yellow"; // asegurar que existe no pisa nada
      },
      disk: (args, disk) => {
        const dir = diskPath(args.path);
        if (dir === null) return null;
        return disk.exists(dir) && disk.isDirectory(dir) ? "met" : "unmet";
      },
      writes: "path",
    },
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
    effects: {
      undo: undoReplace("destination"),
      tier: (args, c) => {
        const source = absolute(args.source, c.canon);
        if (source === null || !underUserFolder(source, c.env, c.canon)) return "yellow";
        return newTargetTier(str(args.destination), c);
      },
      disk: (args, disk) => {
        const source = diskPath(args.source);
        const destination = diskPath(args.destination);
        if (source === null || destination === null) return null;
        return disk.exists(destination) && disk.exists(source) ? "met" : "unmet"; // una copia deja las dos
      },
      writes: "destination",
      danger: writesCode(),
    },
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
    effects: {
      undo: undoMove,
      tier: (args, c) => {
        const pairs = movePairs(args);
        if (pairs === null) return "yellow";
        let tier: "green" | "red" = "green";
        for (const { source, destination } of pairs) {
          const src = absolute(source, c.canon);
          if (src === null || !underUserFolder(src, c.env, c.canon)) return "yellow";
          const t = newTargetTier(destination, c);
          if (t === "yellow") return "yellow";
          if (t === "red") tier = "red";
        }
        return tier;
      },
      disk: (args, disk) => {
        if (!Array.isArray(args.items) || args.items.length === 0) return null;
        for (const item of args.items) {
          if (item === null || typeof item !== "object" || Array.isArray(item)) return null;
          const source = diskPath((item as Record<string, unknown>).source);
          const destination = diskPath((item as Record<string, unknown>).destination);
          if (source === null || destination === null) return null;
          // Mover deja el destino y quita el origen (renombrar en el mismo lugar es un caso: el origen ya no existe con ese nombre).
          const sameName = process.platform === "win32" ? source.toLowerCase() === destination.toLowerCase() : source === destination;
          if (disk.exists(source) && !sameName) return "unmet";
          if (!disk.exists(destination)) return "unmet";
        }
        return "met";
      },
      writes: "destination",
      danger: writesCode(),
    },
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
    effects: {
      undo: undoReplace("path"),
      tier: () => "red", // borrar no se deshace salvo en la Papelera: siempre confirma el usuario
      disk: (args, disk) => {
        const target = diskPath(args.path);
        if (target === null) return null;
        return disk.exists(target) ? "unmet" : "met"; // a la Papelera o permanente, la ruta ya no existe
      },
      danger: (args, homeDirs) => {
        const target = str(args.path);
        if (target === "") return null;
        if (USER_ALIASES.test(target)) return finding("blocked", "delete-user-folder", "Deleting Documents, Desktop, Downloads or another personal folder (or everything in it) is not allowed.");
        // Mismo análisis que el borrado equivalente de un comando; un borrado común (`sensitive`) lo cubre el nivel rojo, no se repite acá.
        const found = classify(`Remove-Item -Recurse -Force "${target.replace(/"/g, "")}"`, { homeDirs });
        return found !== null && found.tier !== "sensitive" ? found : null;
      },
    },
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
    effects: {
      // Comprimir crea (o pisa) el zip; extraer escribe adentro de la carpeta destino.
      undo: (args) => {
        const destination = str(args.destination);
        if (destination === "") return null;
        return { targets: [{ kind: "path", path: destination, role: str(args.action) === "extract" ? "into" : "replace" }] };
      },
      tier: (args, c) => {
        if (args.action === "extract") return "yellow"; // escribe muchos archivos de una vez
        const sources = Array.isArray(args.sources) ? args.sources.map(str) : [];
        for (const s of sources) {
          const abs = absolute(s, c.canon);
          if (abs === null || !underUserFolder(abs, c.env, c.canon)) return "yellow";
        }
        return newTargetTier(str(args.destination), c);
      },
      disk: (args, disk) => {
        const destination = diskPath(args.destination);
        if (destination === null) return null;
        if (!disk.exists(destination)) return "unmet";
        if (args.action === "extract") return disk.isDirectory(destination) ? "met" : "unmet";
        return !disk.isDirectory(destination) && disk.size(destination) > 0 ? "met" : "unmet";
      },
      writes: "destination",
      danger: writesCode({ skipExtract: true }),
    },
  }),
];
