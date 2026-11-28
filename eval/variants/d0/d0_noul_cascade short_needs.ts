import type { Variant } from "../../core/variants/types.ts";
import { extractNoul } from "../../core/variants/labels.ts";
import type { ParsedAnswer } from "../../core/variants/labels.ts";

const d0_noul_cascade: Variant = {
  name: "d0_noul_cascade short_needs",
  mode: "structure",
  prompts: {
    DECISION_PROMPTS: {
      buildFirstQuery: ({ request }) => ({
        state: `Request: ${request}`,
        questions: {
          needs_tools: {
            type: "noul",
            instructions:
              "Does this request require using tools ?",
            criteria: {
              true: "needs_tools -  Uses a tool, file, app, or external service.",
              false: "Pure conversation, explanation, or general knowledge.",
            },
          },
          multiple_actions: {
            type: "noul",
            instructions:
              "Does this request ask for two or more separate actions ?",
            criteria: {
              true: "Two or more distinct tasks, multiple items, or chained steps.",
              false: "At most one action (or no action at all).",
            },
          },
        },
      }),
    },
  },
  resolve: {
    d0: (answers) => {
      const parsed = answers as Record<string, ParsedAnswer>;
      const needsTools = extractNoul(parsed, "needs_tools");
      const multi = extractNoul(parsed, "multiple_actions");
      const chatProb = 1 - needsTools;

      const kind = chatProb >= 0.7 ? "chat" : multi >= 0.5 ? "multi" : "single";
      return {
        kind,
        probabilities: { chat: chatProb, single: kind === "single" ? 1 : 0, multi },
        multi,
      };
    },
  },
};

export default d0_noul_cascade;
