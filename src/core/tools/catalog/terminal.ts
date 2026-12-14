/**
 * Grupo `terminal` (proveedor nativo `jarvis_terminal`, un `CompositeProvider` de `src/tools/composite.ts`): `run_command` y las herramientas de sistema, que son comandos de terminal
 * que no hace falta escribir. Decisión 2 elige entre sus 7 herramientas.
 */

import { isAnyAbsolute } from "../../policy/allowedDirs.ts";
import { isRerunnableCommand } from "../../policy/rerun.ts";
import { tool, type ToolDefinition } from "./define.ts";
import { absolute, finding, LOCAL_OUTPUT, str, undoClipboard, undoCommand, undoSetting, underUserFolder } from "./effects.ts";

/** Estado de la PC, procesos, ajustes, energía, abrir en pantalla y portapapeles (módulo nativo `src/tools/system/`). `list_processes` pasó a ser la sección `processes` de `system_info`. */
const SYSTEM_TOOLS: readonly ToolDefinition[] = [
  tool({
    route: "terminal",
    name: "system_info",
    capability: "READ",
    prompt: {
      criterion: "PC report: hardware, OS, disks, network, processes, ports. No malware scans.",
      params: {
        section: "Section to inspect: overview, hardware, os, disks, services, dev_tools, network, processes, ports or datetime.",
        status: "Only for 'services': 'running' (default), 'stopped' or 'all'.",
        sortBy: "Only for 'processes': 'memory' (default), 'cpu' or 'name'.",
        protocol: "Only for 'ports': 'all' (default), 'tcp' or 'udp'.",
        nameFilter: "Optional case-insensitive substring filter for services, processes or ports.",
        limit: "Maximum items for list sections.",
      },
    },
    behavior: { repeat: "retry_failed" },
    limits: { timeoutMs: 15_000 },
    effects: { output: LOCAL_OUTPUT, verify: { okIsData: true } },
  }),
  tool({
    route: "terminal",
    name: "stop_process",
    capability: "PROCESS_CONTROL",
    prompt: {
      criterion: "Kill a running process by pid or name (it does not send input).",
      params: {
        pid: "Process id to stop (give pid or name).",
        name: "Process name to stop, e.g. 'notepad' (give pid or name). Stops every process with that name.",
        force: "Force termination (default false).",
      },
    },
    limits: { timeoutMs: 12_000 },
    effects: { undo: "none", tier: () => "red", disk: "none" },
  }),
  tool({
    route: "terminal",
    name: "pc_settings",
    capability: "CONFIGURATION",
    prompt: {
      criterion: "Get or set brightness, wifi, bluetooth, dark mode and do not disturb.",
      params: {
        setting: "Setting to read or change: brightness, wifi, bluetooth, dark_mode or do_not_disturb.",
        action: "'get' to read it or 'set' to change it.",
        value: "Only for 'set': 0..100 for brightness, 'on' or 'off' for the others.",
      },
    },
    limits: { timeoutMs: 12_000 },
    effects: {
      undo: undoSetting,
      tier: (args) => (args.action === "get" ? "green" : "yellow"), // leer un ajuste no cambia nada; cambiarlo sí, y se puede revertir
      disk: "none",
    },
  }),
  tool({
    route: "terminal",
    name: "power",
    capability: "PROCESS_CONTROL",
    prompt: {
      criterion: "Lock, sleep, restart or shut down the PC.",
      params: {
        action: "'lock', 'sleep', 'restart' or 'shutdown'.",
        delaySec: "Optional delay in seconds for restart or shutdown.",
        force: "Force close open apps on restart or shutdown (default false).",
      },
    },
    limits: { timeoutMs: 12_000 },
    effects: {
      undo: "none",
      tier: (args) => (args.action === "restart" || args.action === "shutdown" ? "red" : "yellow"), // reiniciar o apagar pierde el trabajo sin guardar
      disk: "none",
      danger: (args) => {
        const action = str(args.action).toLowerCase();
        return action === "shutdown" || action === "restart" ? finding("blocked", "power", "Shutting down or restarting the machine is not allowed.") : null;
      },
    },
  }),
  tool({
    route: "terminal",
    name: "open_on_screen",
    capability: "PROCESS_CONTROL",
    prompt: {
      criterion: "Open an application, a URL or a path on the user's screen.",
      params: {
        target: "Application name (e.g. 'notepad'), http(s) URL, or local path or alias (home, desktop, documents, downloads). It does not return the content: use read_file to read a file.",
        type: "Optional hint: 'auto' (default), 'app', 'url' or 'path'.",
      },
    },
    limits: { timeoutMs: 12_000 },
    effects: {
      undo: "ephemeral",
      tier: (args, c) => {
        const target = str(args.target);
        const kind = str(args.type) === "" || str(args.type) === "auto" ? (/^https?:\/\//i.test(target) ? "url" : isAnyAbsolute(target) || /^(?:home|desktop|documents|downloads|~)(?:[\\/]|$)/i.test(target) ? "path" : "app") : str(args.type);
        if (kind === "url") return "green"; // la herramienta rechaza esquemas peligrosos
        if (kind === "path") {
          const resolved = absolute(target, c.canon);
          if (resolved !== null) return underUserFolder(resolved, c.env, c.canon) ? "green" : "yellow";
          // Sin ruta absoluta solo es verde el alias de carpeta del usuario (`downloads\x.pdf`, `~`),
          // sin `..`, marcadores `{{…}}` ni NUL; cualquier otra ruta sin resolver es amarilla.
          const isAlias = /^(?:home|desktop|documents|downloads|~)(?:[\\/]|$)/i.test(target);
          const unsafe = /(?:^|[\\/])\.\.(?:[\\/]|$)|\{\{|\0/.test(target);
          return isAlias && !unsafe ? "green" : "yellow";
        }
        return "yellow"; // lanzar una aplicación
      },
      disk: "none",
      egress: true,
    },
  }),
  tool({
    route: "terminal",
    name: "clipboard",
    capability: "CONFIGURATION",
    prompt: {
      criterion: "Read or write text in the system clipboard.",
      params: {
        action: "'read' or 'write'.",
        text: "Text to put in the clipboard (only with action 'write').",
      },
    },
    limits: { timeoutMs: 10_000, argCaps: { text: 2000 } },
    effects: {
      undo: undoClipboard,
      tier: (args) => (args.action === "read" ? "green" : "yellow"), // escribir pisa lo que el usuario tenía copiado
      disk: "none",
    },
  }),
];

/**
 * `run_command`: lanza un comando de PowerShell, o continúa uno que sigue vivo (`pid`, con `input` si esperaba entrada).
 * Escritura por catálogo; un comando que `policy/readOnly.ts` demuestra de solo lectura, y una continuación sin `input`, se tratan como lectura llamada por llamada.
 * Repetición: un comando nuevo es `strict` (repetir una escritura idéntica pudo duplicar sus efectos), salvo uno de comprobación o compilación que
 * `policy/rerun.ts` reconoce (`npm test`, `dotnet build`…): `rerun`, que se puede repetir tras un cambio intermedio. Una continuación por `pid` es
 * `allow`, porque esperar más salida repite los mismos argumentos (los topes del paso, `maxCallsPerStep`, acotan las vueltas).
 */
const RUN_COMMAND: ToolDefinition = tool({
  route: "terminal",
  name: "run_command",
  capability: "PROCESS_CONTROL",
  prompt: {
    criterion: "Run any other PowerShell command, or send input to a running one.",
    params: {
      command: "PowerShell command to run, e.g. Get-MpComputerStatus for antivirus status. Omit it when continuing a process (use pid).",
      pid: "Process id from an earlier run_command that is still running or waiting for input.",
      input: "Answer for a process that was waiting for input; only with pid.",
      timeoutSec: "Seconds to wait for the result (default 30, max 300). The process is not killed when it expires.",
      cwd: "Absolute working directory for a new command. Default: the user's home folder.",
    },
  },
  behavior: {
    repeatByArgs: (args) => (typeof args.pid === "number" ? "allow" : typeof args.command === "string" && isRerunnableCommand(args.command) ? "rerun" : "strict"),
  },
  limits: { timeoutMs: 315_000, argCaps: { command: 1000 } },
  effects: { undo: undoCommand, tier: () => "red", disk: "none" }, // un comando que modifica puede hacer cualquier cosa
});

/** El orden es el de los criterios de D2 (`sortByCatalog`): `run_command`, la más general, va al final. */
export const TERMINAL_TOOLS: readonly ToolDefinition[] = [...SYSTEM_TOOLS, RUN_COMMAND];
