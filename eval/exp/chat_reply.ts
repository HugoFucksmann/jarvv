/**
 * eval/exp/chat_reply.ts
 *
 * Prueba la etapa generativa `chat` (charla con una tarea en curso y sin ella, doc de rediseño 05 §3) con el modelo real: se leen las respuestas a mano. Lo que no debe pasar: otro idioma,
 * contar trabajo hecho o hallazgos, preguntas, ofrecer cosas nuevas.
 *
 * Uso: npx tsx eval/exp/chat_reply.ts
 * No toca `src/`.
 */

import { ConfigManager, QwenEngine } from "../core/contract.ts";

const TASK = "Buscá vuelos baratos a Madrid para julio";
const IDLE = ["hola jarvis", "Hola, ¿cómo andás?", "gracias por todo", "buen día!", "hi there"];
const MESSAGES = ["gracias, sos un genio", "hola jarvis, buen día", "jaja qué desorden tenía", "uff, qué día largo", "ok, dale tranqui", "buenas noches", "thanks a lot!", "¿qué opinás de las hojas de cálculo?"];

async function main(): Promise<void> {
  const engine = new QwenEngine(() => ConfigManager.getConfig());
  for (const message of MESSAGES) {
    const started = Date.now();
    const { response } = await engine.generateChat({ message, task: TASK });
    console.log(`«${message}» → ${response} (${Date.now() - started} ms)`);
  }
  console.log("— sin tarea en curso (respuesta de una tarea que D0 clasificó como charla) —");
  for (const message of IDLE) console.log(`«${message}» → ${(await engine.generateChat({ message, task: null })).response}`);
}

void main();
