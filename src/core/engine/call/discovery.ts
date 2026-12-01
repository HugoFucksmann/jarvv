/**
 * JARVIS Core — Descubrimiento de herramientas para una llamada (`runCall`, fase 1) y rutas que se ofrecen a Decisión 1.
 *
 * Qué herramientas del catálogo se pueden usar ahora: las que no exigen un proceso o una búsqueda activos, o cuyo requisito se cumple, menos las vetadas enteras por
 * la lista negra. De ahí salen las rutas que ve Decisión 1 (`availableRoutes`) y las herramientas que ve Decisión 2 (`discoverTools`).
 */

import type { ToolProvider } from "../../tools/provider.ts";
import { isBlacklistedTool } from "../../policy/blacklist.ts";
import type { Blacklist } from "../../policy/blacklist.ts";
import { applyDestination, getToolPolicy, serverOf } from "../../tools/manifest.ts";
import type { ProviderTool } from "../../types/provider.ts";
import type { ExecutableRoute } from "../../types/routes.ts";
import { currentBlacklist } from "./authorize.ts";
import { fromFailure } from "./record.ts";
import type { EngineEnv } from "../shared/env.ts";
import type { CallOutcome } from "../shared/outcomes.ts";

export type Discovery =
  | { readonly kind: "ok"; readonly server: ToolProvider; readonly tools: ProviderTool[] }
  | { readonly kind: "outcome"; readonly outcome: CallOutcome };

/**
 * Herramientas del catálogo que se pueden usar ahora: todas menos las vetadas enteras por la lista negra (FLUJO 2, opciones disponibles). Una herramienta cuya llamada se
 * bloqueó por repetición sigue disponible: el anti-bucle solo bloquea la llamada idéntica, y con otros argumentos pasa.
 */
function usableTools(provider: string, cataloged: readonly ProviderTool[], blacklist: Blacklist): ProviderTool[] {
  return cataloged.filter((t) => !isBlacklistedTool(blacklist, provider, t.name, getToolPolicy(provider, t.name).mutates));
}

/**
 * Rutas que se ofrecen a Decisión 1: las que tienen al menos una herramienta usable. Una ruta cuyo servidor o catálogo no
 * se puede consultar NO se descarta: el fallo aparece al ejecutar y cierra la tarea como infraestructura caída. Una cuyo servidor respondió
 * sin herramientas (una herramienta que no existe en esta plataforma) sí se descarta.
 */
export async function availableRoutes(env: EngineEnv, routes: readonly ExecutableRoute[]): Promise<ExecutableRoute[]> {
  const { deps } = env;
  // En paralelo: si el servidor todavía está arrancando (lo normal en la primera tarea tras encender Jarvis), esperar a cada ruta una tras otra
  // sumaría los arranques de los dos servidores en vez de esperar al más lento. El orden de las rutas se conserva.
  const checked = await Promise.all(
    routes.map(async (route): Promise<ExecutableRoute | null> => {
      const provider = serverOf(route);
      let cataloged: ProviderTool[] = [];
      try {
        cataloged = deps.registry.getProvider(provider) ? applyDestination(route, await deps.registry.getDiscoveredTools(provider)) : [];
      } catch {
        cataloged = [];
      }
      if (cataloged.length > 0) return usableTools(provider, cataloged, currentBlacklist(deps)).length > 0 ? route : null;
      // Sin catálogo: si el servidor existe, respondió y no lo marcaron caído, no tiene herramientas para este destino (`jarvis_terminal` fuera de
      // Windows): no se ofrece. Si falló o no está, se ofrece igual y el fallo cierra la tarea como infraestructura caída al ejecutar.
      const answeredEmpty = deps.registry.getProvider(provider) !== undefined && deps.registry.getUnavailableServers()[provider] === undefined;
      return answeredEmpty ? null : route;
    }),
  );
  return checked.filter((route): route is ExecutableRoute => route !== null);
}

/**
 * Herramientas utilizables del destino. Servidor ausente, sin catálogo disponible o descubrimiento que falla =
 * infraestructura (`service_unavailable`). Que tras filtrar las que exigen un proceso o una búsqueda activos no
 * quede ninguna NO es infraestructura: `no_tools`.
 */
export async function discoverTools(env: EngineEnv, stepId: string, route: ExecutableRoute, provider: string): Promise<Discovery> {
  const { deps } = env;
  const unavailable = (detail: unknown): Discovery => ({ kind: "outcome", outcome: fromFailure(env, stepId, "unavailable", detail) });

  const server = deps.registry.getProvider(provider);
  if (!server) return unavailable(`Servidor '${provider}' no disponible.`);

  let cataloged: ProviderTool[];
  try {
    cataloged = applyDestination(route, await deps.registry.getDiscoveredTools(provider));
  } catch (error) {
    return unavailable(error);
  }
  if (cataloged.length === 0) {
    const down = deps.registry.getUnavailableServers()[provider];
    return unavailable(
      `Discovery: no hay herramientas catalogadas disponibles para el destino '${route}' en '${provider}'${down ? `: servidor no disponible (${down.reason}).` : "."}`,
    );
  }

  const usable = usableTools(provider, cataloged, currentBlacklist(deps));
  if (usable.length === 0) {
    console.warn(`[Engine] no hay herramientas utilizables en el destino '${route}'.`);
    return { kind: "outcome", outcome: { kind: "no_tools" } };
  }
  return { kind: "ok", server, tools: usable };
}
