/**
 * JARVIS Core — Contratos del motor.
 *
 * Interfaces mínimas, sin implementaciones ni composición: el descubrimiento de herramientas, las decisiones (ruta,
 * herramienta, revisión de argumentos y verificación) y el modelo generativo (argumentos, pregunta, plan y respuesta final,
 * todos desde las vistas del contexto). Los motores (`models/`) los implementan y `engine/` los consume; ninguno de los
 * dos lados importa del otro. La composición (`createEngineServices`) vive en `engine/shared/services.ts`.
 */

export * from "./contracts/decisions.ts";
export * from "./contracts/deps.ts";
export * from "./contracts/generation.ts";
