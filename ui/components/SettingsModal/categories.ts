/** Categorías de la configuración: nombre, íconos y las palabras con que las encuentra el buscador. */

import type React from "react";
import { Brain, Cpu, Shield, SlidersHorizontal, Volume2, Activity } from "lucide-react";

export type CategoryId = "models" | "security" | "execution" | "voice" | "traces" | "memory";

export interface CategoryMeta {
  id: CategoryId;
  label: string;
  shortDesc: string;
  icon: React.ComponentType<{ className?: string }>;
  fieldIds: string[];
  keywords: string[];
}

export const CATEGORIES: CategoryMeta[] = [
  {
    id: "models",
    label: "Modelos e IA",
    shortDesc: "Qwen, Decision 2.0, timeouts",
    icon: Cpu,
    fieldIds: [
      "cfg-decision-timeout",
      "cfg-qwen-timeout",
      "cfg-qwen-thinking-timeout",
      "cfg-model-pause-max",
      "cfg-qwen-ctx",
      "cfg-decision-ctx",
      "cfg-max-tok-args",
      "cfg-max-tok-final",
    ],
    keywords: [
      "modelo",
      "modelos",
      "qwen",
      "ollama",
      "url",
      "thinking",
      "decision",
      "timeout",
      "pausa",
      "contexto",
      "num_ctx",
      "tokens",
      "qwenmaxtokens",
      "keep-alive",
      "keepalive",
    ],
  },
  {
    id: "security",
    label: "Seguridad y Guard",
    shortDesc: "Modo auto, carpetas, reglas",
    icon: Shield,
    fieldIds: [],
    keywords: [
      "seguridad",
      "guard",
      "auto",
      "automode",
      "niveles",
      "riesgo",
      "carpetas",
      "directorios",
      "alloweddirectories",
      "lista negra",
      "blacklist",
      "reglas",
      "regex",
    ],
  },
  {
    id: "execution",
    label: "Ejecución y proveedores",
    shortDesc: "Herramientas, web, comandos",
    icon: SlidersHorizontal,
    fieldIds: [
      "cfg-provider-timeout",
      "cfg-web-judge-timeout",
      "cfg-runcmd-default",
      "cfg-runcmd-max",
    ],
    keywords: [
      "provider",
      "stdio",
      "desktop",
      "commander",
      "search",
      "web",
      "juez",
      "bm25",
      "run_command",
      "terminal",
      "timeout",
      "comando",
    ],
  },
  {
    id: "voice",
    label: "Voz (TTS)",
    shortDesc: "Síntesis local y Telegram",
    icon: Volume2,
    fieldIds: [],
    keywords: ["voz", "tts", "audio", "telegram", "phonon", "ffmpeg", "voice", "nota"],
  },
  {
    id: "memory",
    label: "Memoria",
    shortDesc: "Datos y rutinas que recuerda",
    icon: Brain,
    fieldIds: [],
    keywords: ["memoria", "recordar", "acordate", "dato", "datos", "rutina", "rutinas", "olvidar"],
  },
  {
    id: "traces",
    label: "Trazas y retención",
    shortDesc: "Auditoría, disco y entorno",
    icon: Activity,
    fieldIds: ["cfg-retention-days", "cfg-log-retention-days", "cfg-retention-max-mb"],
    keywords: [
      "traza",
      "trazas",
      "auditoria",
      "traceenabled",
      "tracepath",
      "retencion",
      "dias",
      "logs",
      "refs",
      "disco",
      "mb",
      "entorno",
      "limites",
    ],
  },
];
