/**
 * d0_action_split — 2 preguntas noul
 *
 * Problema de prod: "¿podés buscar X?", "pasame este JSON a Markdown", "¿por qué falla este
 * comando?", "de esta lista decime cuáles están repetidos" → se clasifican como single/multi
 * porque el modelo ve acción implícita. Son chat.
 *
 * Problema de d0_intent_split (3 noul): el producto is_imperative × needs_real_io colapsa
 * en multi borderline ("buscá dónde quedó X y abrilo") porque any ambigüedad en un factor
 * arruina el producto → 0% en d0_4.
 *
 * Estrategia con 2 noul:
 *
 *   1. `needs_real_action`: ¿cumplir esto requiere que el asistente HAGA algo real en la PC
 *      o la web — más allá de pensar, explicar, o transformar contenido que el usuario ya
 *      proveyó? Los casos borderline que prod falla son explícitamente false:
 *        - preguntas de capacidad ("¿podés buscar X?") → false
 *        - transformaciones de texto del contenido ya dado ("convertí este JSON", "de esta
 *          lista decime cuáles están repetidos") → false
 *        - explicaciones / preguntas de conocimiento general → false
 *
 *   2. `is_multi_goal`: ¿hay 2+ objetivos separados, o uno cuyo resultado alimenta al
 *      siguiente? Igual que noul_cascade pero sin el producto multiplicativo que lo distorsiona.
 *
 * Resolve:
 *   - chat  → needs_real_action < 0.3  (chatProb = 1 − needs_real_action ≥ 0.7)
 *   - multi → is_multi_goal ≥ 0.5
 *   - single → resto
 */

import type { Variant } from "../../core/variants/types.ts";
import { extractNoul } from "../../core/variants/labels.ts";
import type { ParsedAnswer } from "../../core/variants/labels.ts";

const d0_action_split: Variant = {
  name: "d0_action_split",
  mode: "structure",
  prompts: {
    DECISION_PROMPTS: {
      buildFirstQuery: ({ request }) => ({
        state: `Request: ${request}`,
        questions: {
          needs_real_action: {
            type: "noul",
            instructions:
              "Would completing this request require the assistant to actually perform a real action — accessing files, running commands, browsing the web, or controlling an app — rather than just thinking, explaining, or working with content the user already provided?",
            criteria: {
              true: [
                "The request directs the assistant to do something that touches external systems:",
                "open, search, download, move, copy, run, write to or read from a file path, check a port, fetch a live URL, control an application.",
                "Example: 'Buscá el archivo X', 'Abrí Chrome', 'Leé C:/archivo.txt', 'Fijate qué puerto usa el backend'.",
              ].join(" "),
              false: [
                "The assistant can answer purely by reasoning or working with content already in the conversation:",
                "(a) capability or hypothetical question ('¿podés buscar X?', '¿cómo harías para…?'),",
                "(b) text transformation of content the user pasted ('convertí este JSON a Markdown', 'de esta lista decime cuáles están repetidos'),",
                "(c) explanation or general knowledge ('¿por qué falla este comando?', '¿qué significa CORS?', '¿cuántos MB son 4 GB?'),",
                "(d) greeting or small talk.",
              ].join(" "),
            },
          },
          is_multi_goal: {
            type: "noul",
            instructions:
              "Does the request contain two or more separate goals, or is one action's result needed to start the next?",
            criteria: {
              true: [
                "Two or more distinct tasks that could each stand alone ('buscá X y guardalo en Y', 'leé X y copiá el título al portapapeles'),",
                "or a chain where step 2 depends on step 1's output ('fijate qué puerto usa el .env y revisá si ya está ocupado').",
              ].join(" "),
              false: [
                "A single coherent goal.",
                "Even if it has obvious sub-steps (e.g., downloading a file involves navigating to a URL), it counts as one goal.",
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
      const actionP = extractNoul(parsed, "needs_real_action");
      const multiP  = extractNoul(parsed, "is_multi_goal");

      const chatProb = 1 - actionP;

      let kind: "chat" | "single" | "multi";
      if (chatProb >= 0.7) {
        kind = "chat";
      } else if (multiP >= 0.5) {
        kind = "multi";
      } else {
        kind = "single";
      }

      return {
        kind,
        probabilities: { chat: chatProb, single: kind === "single" ? actionP : 0, multi: multiP },
        multi: multiP,
      };
    },
  },
};

export default d0_action_split;
