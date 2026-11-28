/**
 * d0_intent_split
 *
 * Estrategia: tres preguntas noul que atacan los errores más frecuentes de prod en D0.
 *
 * El problema de prod: confunde preguntas SOBRE acciones con pedidos de HACER acciones.
 * Ejemplos que debe clasificar como `chat`:
 *   - "¿Podés buscar X?" → pregunta de capacidad, no pedido
 *   - "¿Por qué falla este comando?" → pregunta técnica, sin herramientas
 *   - "Pasame este JSON a tabla Markdown" → transformación mental, sin I/O real
 *   - "De esta lista, decime cuáles están repetidos" → razonamiento, sin herramientas
 *
 * Las tres preguntas:
 *   1. `is_imperative`: ¿El usuario pide HACER algo (imperativo) o está preguntando/pidiendo info?
 *      Separa "buscá X" (sí) de "¿podés buscar X?" o "¿qué hace X?" (no)
 *
 *   2. `needs_real_io`: ¿La tarea requiere I/O real (web, disco, terminal, apps)?
 *      Separa "mové este archivo" (sí) de "convertí este texto a Markdown" o "explicame este error" (no)
 *
 *   3. `has_multiple_goals`: ¿Hay 2+ objetivos independientes, o uno cuyo resultado alimenta otro?
 *      Igual que prod pero solo se consulta si las dos anteriores sugieren acción.
 *
 * Lógica de resolución:
 *   - chat  → NOT is_imperative OR NOT needs_real_io  (alguno de los dos guarda)
 *   - multi → has_multiple_goals ≥ 0.5
 *   - single → resto
 *
 * El umbral de chat usa la combinación de ambas señales:
 *   chatScore = 1 - (is_imperative * needs_real_io)   → si cualquiera es baja, el chat sube
 *   si chatScore ≥ 0.7 → chat
 */

import type { Variant } from "../../core/variants/types.ts";
import { extractNoul } from "../../core/variants/labels.ts";
import type { ParsedAnswer } from "../../core/variants/labels.ts";

const d0_intent_split: Variant = {
  name: "d0_intent_split",
  mode: "structure",
  prompts: {
    DECISION_PROMPTS: {
      buildFirstQuery: ({ request }) => ({
        state: `Request: ${request}`,
        questions: {
          is_imperative: {
            type: "noul",
            instructions:
              "Is the user giving a direct command to perform an action (imperative), rather than asking a question, requesting an explanation, or asking about capabilities?",
            criteria: {
              true: [
                "The request uses an imperative verb directing the assistant to do something: search, download, open, run, move, create, write, find (and actually do it).",
                "Example: 'Buscá el archivo', 'Abrí Chrome', 'Descargá el instalador'.",
              ].join(" "),
              false: [
                "The request is a question ('¿podés…?', '¿qué hace…?', '¿por qué…?'), an explanation request, a capability check, or a mental/text operation with no real-world side effect.",
                "Example: '¿Podés buscar X?', 'Explicame este error', 'Pasame esto a Markdown', 'De esta lista decime cuáles están repetidos'.",
              ].join(" "),
            },
          },
          needs_real_io: {
            type: "noul",
            instructions:
              "Would completing this request require actual I/O: touching the filesystem, running a command in a terminal, browsing the web, or controlling an app — as opposed to pure reasoning or text transformation?",
            criteria: {
              true: [
                "The task requires reading or writing files, running shell commands, fetching live data from the web, or interacting with a running application.",
                "Example: 'Mové este PDF', 'Buscá en la web', 'Corré este script', 'Abrí Spotify'.",
              ].join(" "),
              false: [
                "The task can be done purely by thinking: explaining a concept, transforming text the user already provided, answering from general knowledge, or doing arithmetic.",
                "Example: 'Convertí este JSON a Markdown', 'Explicame CORS', '¿Cuántos MB son 4 GB?', 'De esta lista decime cuáles están repetidos'.",
              ].join(" "),
            },
          },
          has_multiple_goals: {
            type: "noul",
            instructions:
              "Does the request contain two or more distinct goals, or one action whose result is needed to start the next?",
            criteria: {
              true: [
                "Multiple independent tasks ('buscá X y guardá en Y'), or a chain where step 2 depends on the output of step 1 ('buscá el archivo y luego comprimilo').",
              ].join(" "),
              false: [
                "A single coherent goal, even if it has obvious sub-steps (e.g., downloading a file is one goal even though it involves navigating to a URL).",
              ].join(" "),
            },
          },
        },
      }),
    },
  },
  resolve: {
    d0: (answers) => {
      const parsed = answers as Record<string, ParsedAnswer>;
      const isImperative = extractNoul(parsed, "is_imperative");   // prob de "sí"
      const needsRealIo  = extractNoul(parsed, "needs_real_io");   // prob de "sí"
      const multiGoals   = extractNoul(parsed, "has_multiple_goals");

      // chatScore: sube cuando cualquiera de las dos señales dice "no acción real"
      // Usamos el producto para que ambas deban ser altas para que sea acción.
      const actionScore = isImperative * needsRealIo;
      const chatProb    = 1 - actionScore;

      let kind: "chat" | "single" | "multi";
      if (chatProb >= 0.7) {
        kind = "chat";
      } else if (multiGoals >= 0.5) {
        kind = "multi";
      } else {
        kind = "single";
      }

      return {
        kind,
        probabilities: {
          chat:   chatProb,
          single: kind === "single" ? 1 - chatProb : 0,
          multi:  multiGoals,
        },
        multi: multiGoals,
      };
    },
  },
};

export default d0_intent_split;
