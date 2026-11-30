# Documentación de JARVIS

Índice único de la documentación técnica del proyecto. Los documentos describen el estado vigente del código salvo los marcados como históricos.

## Visión
- [`VISION.md`](VISION.md) — Qué es ROOT, su diferencial (latencia), la idea de sub agentes como tools y el objetivo de mejora.

## Arquitectura y flujo
- [`arquitectura/ARCHITECTURE.md`](arquitectura/ARCHITECTURE.md) — Componentes, dependencias entre capas, invariantes y archivos base del núcleo.
- [`arquitectura/CORE_FLOW.md`](arquitectura/CORE_FLOW.md) — Ciclo de vida de las tareas, modos reactivo/deliberativo, decisiones D0–D5, Guard, verificación y límites.
- [`arquitectura/CONTEXT_AND_MEMORY.md`](arquitectura/CONTEXT_AND_MEMORY.md) — `TaskContext`, derivaciones, vistas de prompts, refs en disco, trazas y memoria entre tareas.
- [`arquitectura/TOOLS.md`](arquitectura/TOOLS.md) — Catálogo cerrado (6 rutas), contrato de proveedores nativos/MCP y pipeline de `web_search`.

## API HTTP
- [`api/JARVIS_API.md`](api/JARVIS_API.md) — Contrato HTTP/SSE (`/api/jarvis/*` y `/api/providers/*`), `TaskDto`, esperas y errores.

## Configuración
- [`configuracion/CONFIGURACION.md`](configuracion/CONFIGURACION.md) — `jarvis-config.json`, defaults del código, claves restringidas por HTTP, `.env` y `data/memory.json`.

## Operación y entorno
- [`operacion/OLLAMA_MODELOS_TEXTO.md`](operacion/OLLAMA_MODELOS_TEXTO.md) — Variantes sin proyector de visión (`-text`), `num_ctx`, `keep_alive` y precalentamiento en 8 GB de VRAM.
- [`operacion/TELEGRAM_Y_VOZ.md`](operacion/TELEGRAM_Y_VOZ.md) — Bot de Telegram y servidor local TTS (`phonon_server.py` + `ffmpeg`).
- [`operacion/WINDOWS_TERMINAL.md`](operacion/WINDOWS_TERMINAL.md) — Operación vigente de `run_command` en Windows/PowerShell.
- [`operacion/free_search_mcp.md`](operacion/free_search_mcp.md) — Referencia externa de `free-search-mcp 0.18.0` (herramientas, filtros, motores y variables).

## Evaluación y análisis histórico
- [`../eval/README.md`](../eval/README.md) — Guía de uso del laboratorio de evaluación (`eval/`).
- [`evaluacion/limitaciones/README.md`](evaluacion/limitaciones/README.md) — Índice de fichas de limitaciones de modelos y casos descartados del flujo *(histórico)*.
- [`evaluacion/limitaciones/d3-2b.md`](evaluacion/limitaciones/d3-2b.md) — Limitaciones observadas en el modelo de decisión `d3:2b` *(histórico)*.
- [`evaluacion/limitaciones/qwen-3.5-4b.md`](evaluacion/limitaciones/qwen-3.5-4b.md) — Limitaciones observadas en el modelo generativo `qwen3.5:4b` *(histórico)*.
