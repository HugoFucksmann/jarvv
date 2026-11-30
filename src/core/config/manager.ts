/**
 * JARVIS Core — Configuración vigente: la carga de `jarvis-config.json`, la actualización con aviso a los suscriptores y el guardado atómico.
 * Toda lectura o escritura pasa por `normalize`, así que el objeto en memoria siempre cumple la forma de `JarvisConfig`.
 */

import fs from "node:fs";
import path from "node:path";
import { normalize } from "./normalize.ts";
import type { ConfigPatch, JarvisConfig } from "./schema.ts";

interface ConfigChangeEvent {
  readonly prev: JarvisConfig;
  readonly next: JarvisConfig;
}

type ConfigChangeListener = (event: ConfigChangeEvent) => void;

const CONFIG_FILE_PATH = path.resolve(process.cwd(), "jarvis-config.json");

export class ConfigManager {
  private static currentConfig: JarvisConfig = ConfigManager.loadConfig();
  private static readonly changeListeners = new Set<ConfigChangeListener>();

  /** Suscribe un oyente a los cambios de configuración (`updateConfig`). Devuelve la función para desuscribirse. */
  static onChange(listener: ConfigChangeListener): () => void {
    ConfigManager.changeListeners.add(listener);
    return () => {
      ConfigManager.changeListeners.delete(listener);
    };
  }

  /** Copia profunda: modificarla no altera la configuración activa. */
  static getConfig(): JarvisConfig {
    return structuredClone(ConfigManager.currentConfig);
  }

  static updateConfig(patch: ConfigPatch): JarvisConfig {
    const prev = ConfigManager.currentConfig;
    const next = normalize({
      ...prev,
      ...patch,
      freeSearchMcp: { ...prev.freeSearchMcp, ...patch.freeSearchMcp },
      qwenMaxTokens: { ...prev.qwenMaxTokens, ...patch.qwenMaxTokens },
    }, prev);
    ConfigManager.currentConfig = next;
    ConfigManager.saveConfig(next);
    for (const listener of [...ConfigManager.changeListeners]) {
      try {
        listener({ prev: structuredClone(prev), next: structuredClone(next) });
      } catch (error) {
        console.error("[ConfigManager] un suscriptor de onChange falló:", error);
      }
    }
    return ConfigManager.getConfig();
  }

  private static loadConfig(): JarvisConfig {
    try {
      if (fs.existsSync(CONFIG_FILE_PATH)) {
        return normalize(JSON.parse(fs.readFileSync(CONFIG_FILE_PATH, "utf-8")));
      }
    } catch (e) {
      console.warn("[ConfigManager] No se pudo leer el archivo de configuración local. Usando defaults:", e);
    }
    return normalize({});
  }

  /** Escritura atómica: un corte a mitad de escritura no corrompe el archivo vigente. */
  private static saveConfig(cfg: JarvisConfig): void {
    try {
      const tmp = `${CONFIG_FILE_PATH}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), "utf-8");
      fs.renameSync(tmp, CONFIG_FILE_PATH);
    } catch (e) {
      console.warn("[ConfigManager] Error al guardar configuración en archivo local:", e);
    }
  }
}
