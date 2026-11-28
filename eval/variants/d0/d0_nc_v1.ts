/**
 * d0_nc_v1 — "Should the assistant act right now?"
 *
 * Cambios vs noul_cascade:
 *   Q1: Más corto y directo. Criterio false añade "the user explicitly says not to run anything"
 *       para capturar "No lo corras, solo explicame". Criterio true lista verbos concretos.
 *   Q2: Añade que múltiples items del mismo tipo NO cuentan como multiple goals.
 */

import type { Variant } from "../../core/variants/types.ts";
import { extractNoul } from "../../core/variants/labels.ts";
import type { ParsedAnswer } from "../../core/variants/labels.ts";

const d0_nc_v1: Variant = {
  name: "d0_nc_v1",
  mode: "structure",
  prompts: {
    DECISION_PROMPTS: {
      buildFirstQuery: ({ request }) => ({
        state: `Request: ${request}`,
        questions: {
          needs_action: {
            type: "noul",
            instructions: "Should the assistant perform a real action on the computer or web right now?",
            criteria: {
              true: "Yes: open, search, download, run a command, read or write a specific file or path, copy something to the clipboard, control a running application.",
              false: "No: answer a question, explain an error or concept, show the equivalent of a command, describe how something works, or the user explicitly says not to run or do anything ('just explain', 'don't run it', 'can you do X later?').",
            },
          },
          is_compound: {
            type: "noul",
            instructions: "Are there two or more separate things to accomplish, or does one result feed the next step?",
            criteria: {
              true: "Two or more different-kind actions in sequence, or the output of step 1 is required to start step 2. Examples: find a file then open it; look up a URL then copy the title to clipboard; read a file then write a summary elsewhere.",
              false: "One action, even if applied to multiple items of the same type (moving two files is still one move operation) or if it has obvious sub-steps that form a single coherent goal.",
            },
          },
        },
      }),
    },
  },
  resolve: {
    d0: (answers) => {
      const parsed = answers as Record<string, ParsedAnswer>;
      const actionP = extractNoul(parsed, "needs_action");
      const multi   = extractNoul(parsed, "is_compound");
      const chatProb = 1 - actionP;
      const kind = chatProb >= 0.7 ? "chat" : multi >= 0.5 ? "multi" : "single";
      return { kind, probabilities: { chat: chatProb, single: kind === "single" ? 1 : 0, multi }, multi };
    },
  },
};

export default d0_nc_v1;
