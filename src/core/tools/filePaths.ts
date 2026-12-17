/**
 * JARVIS Core — Utilidades compartidas de rutas, alias del usuario, `allowedDirectories`,
 * prevención de escapes por enlaces simbólicos, cancelación y formato para proveedores nativos.
 *
 * Vive en `src/core/tools/` para que los distintos grupos (`files`, `files_read`, `files_write`,
 * `system`, `web`) puedan compartirlo sin importarse entre sí (`tests/architecture.test.ts`).
 *
 * Fachada: la implementación está en `paths/` (`aliases`, `resolve`, `format`, `execution`).
 */

export * from "./paths/aliases.ts";
export * from "./paths/format.ts";
export * from "./paths/pathUtils.ts";
export * from "./paths/execution.ts";
export * from "./paths/resolve.ts";
