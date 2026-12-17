/** Configuración y catálogo de herramientas: lo que se expone por HTTP y lo que se rechaza. */

import type express from "express";
import { ConfigManager } from "../../core/config/manager.ts";
import { FILE_ONLY_KEYS, LAUNCH_ONLY_KEYS, type JarvisConfig, type StdioServerConfig } from "../../core/config/schema.ts";
import type { ProviderRegistry } from "../../core/tools/registry.ts";
import { telegramConfigFromEnv } from "../../telegram/config.ts";
import { messageOf } from "./shared.ts";

/**
 * Quita de un parche lo que solo se edita en el archivo: los campos que definen el proceso de un servidor MCP (`LAUNCH_ONLY_KEYS`) y las
 * carpetas donde Jarvis escribe y borra (`FILE_ONLY_KEYS`).
 */
export function withoutLaunchFields(body: Record<string, unknown>): Record<string, unknown> {
  const patch = { ...body };
  for (const key of FILE_ONLY_KEYS) {
    if (!(key in patch)) continue;
    delete patch[key];
    console.warn(`[Config] se ignora '${key}' (solo se cambia en jarvis-config.json).`);
  }
  for (const server of ['freeSearchMcp']) {
    const value = patch[server];
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
    const rest = { ...(value as Record<string, unknown>) };
    const ignored = LAUNCH_ONLY_KEYS.filter((key) => key in rest);
    for (const key of ignored) delete rest[key];
    if (ignored.length > 0) console.warn(`[Config] '${server}': se ignoran ${ignored.join(', ')} (solo se cambian en jarvis-config.json).`);
    patch[server] = rest;
  }
  return patch;
}

function omitServerEnv(server: StdioServerConfig): StdioServerConfig {
  const { env: _env, ...rest } = server;
  return rest;
}

/**
 * Quita `env` de los servidores MCP antes de enviar la configuración por HTTP (`GET/POST /config`): evita exponer variables
 * de entorno o credenciales configuradas para subprocesos. La UI no lee `env`, y `POST /config` lo conserva en disco vía `withoutLaunchFields`.
 */
export function sanitizeConfigForHttp(config: JarvisConfig): JarvisConfig {
  return {
    ...config,
    freeSearchMcp: omitServerEnv(config.freeSearchMcp),
  };
}

export function registerDiscoveryAndConfig(router: express.Router, registry: ProviderRegistry): void {
  // Refrescar el catálogo de herramientas.
  router.post('/refresh-discovery', async (_req, res) => {
    try {
      const tools = await registry.discoverAll(true);
      res.json({ tools, unavailableServers: registry.getUnavailableServers() });
    } catch (err: unknown) {
      res.json({ tools: {}, error: messageOf(err, 'Error al refrescar el catálogo.') });
    }
  });

  // Configuración de los endpoints externos.
  router.get('/config', (_req, res) => {
    res.json({ ...sanitizeConfigForHttp(ConfigManager.getConfig()), telegramAvailable: telegramConfigFromEnv(process.env, 0).config !== null });
  });
  router.post('/config', (req, res) => {
    if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
      return void res.status(400).json({ error: 'Se requiere un objeto JSON con las claves a cambiar.' });
    }
    res.json(sanitizeConfigForHttp(ConfigManager.updateConfig(withoutLaunchFields(req.body) as Parameters<typeof ConfigManager.updateConfig>[0])));
  });
}
