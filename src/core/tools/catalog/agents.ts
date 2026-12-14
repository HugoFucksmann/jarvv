/**
 * Grupo `agents` (proveedor nativo `jarvis_agents`, `src/tools/agents/`): agentes externos a los que se delega un ítem entero (doc de rediseño 03, tipo A).
 *
 * - Los argumentos los arma el código (`codeArgs`, `engine/call/delegate.ts`): el objetivo del ítem, el pedido, los hallazgos, las rutas que la tarea conoce y el sobre de
 *   capacidad (carpeta, permiso, red, minutos). El generativo no produce nada.
 * - El lanzamiento es rojo siempre: lo confirma el usuario viendo el sobre. La continuación (`{ pid }`, `{ pid, input }`) también la arma el código.
 * - Lo que devuelve el agente es externo y privado (taint). La llamada se aprueba sin Decisión 4 si el proveedor comprobó lo hecho contra el checkpoint (`status: done`).
 */

import { tool, type ToolDefinition } from "./define.ts";
import { AGENT_OUTPUT } from "./effects.ts";

export const AGENT_TOOLS: readonly ToolDefinition[] = [
  tool({
    route: "agents",
    name: "claude_code",
    capability: "DELEGATION",
    prompt: { criterion: "Claude Code: changes to a code project, or a long investigation with a report." },
    // La continuación (`{ pid }`) repite los mismos argumentos mientras el agente trabaja: no es un bucle.
    behavior: { codeArgs: true, repeatByArgs: (args) => (args.pid !== undefined ? "allow" : "strict") },
    // Cuánto espera cada consulta (el proveedor vuelve un poco antes con `status: running`); el total lo pone `maxMinutes` del sobre.
    limits: { timeoutMs: 300_000 },
    effects: {
      output: AGENT_OUTPUT,
      egress: true,
      // Lanzar es rojo: lo confirma el usuario viendo el sobre. Seguir el encargo ya aprobado (`{ pid }`) no vuelve a preguntar.
      tier: (args) => (args.pid !== undefined ? "green" : "red"),
      // Lo que cambió el agente se ve en el diff contra el checkpoint (lo informa la llamada); el diario no lo copia.
      undo: "none",
      disk: "none",
      verify: { doneWhen: /^\s*status:\s*done\b/i },
    },
  }),
];
