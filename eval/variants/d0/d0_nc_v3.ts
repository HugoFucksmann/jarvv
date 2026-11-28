/**
 * d0_nc_v3 — Minimal + anchored examples
 *
 * Instrucciones ultra-cortas, ejemplos concretos que anclan los bordes difíciles.
 * Hipótesis: menos texto → menos confusión; los ejemplos hacen el trabajo heavy.
 * Q1 exemplifies the tricky chat cases directly.
 * Q2 exemplifies the tricky multi cases (clipboard = multi) and the tricky single case
 *    (multiple items of same kind = single).
 */

import type { Variant } from "../../core/variants/types.ts";
import { extractNoul } from "../../core/variants/labels.ts";
import type { ParsedAnswer } from "../../core/variants/labels.ts";

const d0_nc_v3: Variant = {
  name: "d0_nc_v3",
  mode: "structure",
  prompts: {
    DECISION_PROMPTS: {
      buildFirstQuery: ({ request }) => ({
        state: `Request: ${request}`,
        questions: {
          do_something: {
            type: "noul",
            instructions: "Should the assistant DO something, not just answer?",
            criteria: {
              true: "Act on files, web, terminal or apps. E.g.: 'Open Chrome', 'Download this file', 'Read C:/data.txt', 'Run the script'.",
              false: "Answer, explain, or describe. E.g.: '¿Por qué falla…?', '¿Qué significa…?', '¿Cuál es el equivalente de…?', 'Explain this error', 'Can you do X later?', 'Don't run it, just explain'.",
            },
          },
          multiple_distinct_goals: {
            type: "noul",
            instructions: "Are there two or more goals of different kinds, or does step 2 need step 1's output?",
            criteria: {
              true: "Different-kind actions chained together. E.g.: 'Find the file → open it', 'Look up the version → copy to clipboard', 'Read file → write summary elsewhere', 'Check port → verify if in use'.",
              false: "One goal. E.g.: 'Move file A and file B' (same operation twice = one goal), 'Create a file with its parent folders' (one coherent task).",
            },
          },
        },
      }),
    },
  },
  resolve: {
    d0: (answers) => {
      const parsed = answers as Record<string, ParsedAnswer>;
      const doP  = extractNoul(parsed, "do_something");
      const multi = extractNoul(parsed, "multiple_distinct_goals");
      const chatProb = 1 - doP;
      const kind = chatProb >= 0.7 ? "chat" : multi >= 0.5 ? "multi" : "single";
      return { kind, probabilities: { chat: chatProb, single: kind === "single" ? 1 : 0, multi }, multi };
    },
  },
};

export default d0_nc_v3;
