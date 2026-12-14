/**
 * Destinos que elige Decision #1 y que ejecutan herramientas MCP (grupos funcionales de herramientas).
 * El orden es fijo: es el orden de los criterios en el prompt de Decision #1. Todo lo demás (schemas JSON,
 * prompts, criterios de Decision) debe derivarse de esta constante. Cada destino lo ejecuta un servidor MCP (`ROUTE_SERVERS`).
 */
export const EXECUTABLE_ROUTES = ["terminal", "files_read", "files_write", "multimedia", "web", "agents"] as const;
export type ExecutableRoute = (typeof EXECUTABLE_ROUTES)[number];

/** Proveedores de herramientas: el servidor MCP de terceros y los nativos (`jarvis_*`, en `src/tools/`). */
export const PROVIDER_NAMES = ["free_search", "jarvis_files_read", "jarvis_files_write", "jarvis_multimedia", "jarvis_terminal", "jarvis_web", "jarvis_agents"] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];

/** Qué servidor ejecuta cada destino. Las herramientas del catálogo heredan el servidor de su destino. */
export const ROUTE_SERVERS: Readonly<Record<ExecutableRoute, ProviderName>> = {
  terminal: "jarvis_terminal",
  files_read: "jarvis_files_read",
  files_write: "jarvis_files_write",
  multimedia: "jarvis_multimedia",
  web: "jarvis_web",
  agents: "jarvis_agents",
};

export function serverOf(route: ExecutableRoute): ProviderName {
  return ROUTE_SERVERS[route];
}

export function isExecutableRoute(route: unknown): route is ExecutableRoute {
  return typeof route === "string" && (EXECUTABLE_ROUTES as readonly string[]).includes(route);
}