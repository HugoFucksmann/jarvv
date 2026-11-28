/**
 * d0_nc_v2 — "Is this a question or a command?"
 *
 * Estrategia distinta: Q1 detecta si es conversacional (pregunta/explicación) en lugar de
 * si necesita herramientas. Más fácil para el modelo: forma gramatical + intención declarada.
 * Q2 igual a v1: distingue acciones de distinto tipo de acciones del mismo tipo repetidas.
 */

import type { Variant } from "../../core/variants/types.ts";
import { extractNoul } from "../../core/variants/labels.ts";
import type { ParsedAnswer } from "../../core/variants/labels.ts";

const d0_nc_v2: Variant = {
  name: "d0_nc_v2",
  mode: "structure",
  prompts: {
    DECISION_PROMPTS: {
      buildFirstQuery: ({ request }) => ({
        state: `Request: ${request}`,
        questions: {
          is_command: {
            type: "noul",
            instructions: "Is this a direct command to act, rather than a question, explanation request, or capability check?",
            criteria: {
              true: "The user gives an imperative: do X, find Y, open Z, run this, write to that path. The assistant should perform an action, not just answer.",
              false: "The user asks a question (starts with ¿, 'why', 'what', 'how', 'when', 'which', 'can you'), requests an explanation, asks what something means, asks for the equivalent of a command, or checks whether the assistant can do something ('can you…?', '¿podés…?').",
            },
          },
          two_or_more_goals: {
            type: "noul",
            instructions: "Does this request ask for two or more distinct goals, or is one result needed to start the next?",
            criteria: {
              true: "Actions of different kinds in sequence, or step 2 depends on step 1's output. Examples: 'find the file and open it'; 'look up the version and copy it to clipboard'; 'read the file and save a summary'.",
              false: "One goal, even if it involves multiple items of the same kind (moving two files is one move operation) or has obvious sub-steps that form a single coherent task.",
            },
          },
        },
      }),
    },
  },
  resolve: {
    d0: (answers) => {
      const parsed = answers as Record<string, ParsedAnswer>;
      const commandP = extractNoul(parsed, "is_command");
      const multi    = extractNoul(parsed, "two_or_more_goals");
      const chatProb = 1 - commandP;
      const kind = chatProb >= 0.7 ? "chat" : multi >= 0.5 ? "multi" : "single";
      return { kind, probabilities: { chat: chatProb, single: kind === "single" ? 1 : 0, multi }, multi };
    },
  },
};

export default d0_nc_v2;
