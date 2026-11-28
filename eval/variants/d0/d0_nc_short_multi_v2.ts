import type { Variant } from "../../core/variants/types.ts";
import { extractNoul } from "../../core/variants/labels.ts";
import type { ParsedAnswer } from "../../core/variants/labels.ts";

const variant: Variant = {
  name: "d0_nc_short_multi_v2",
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
          multi: {
            type: "noul",
            instructions:
              "Does the request ask for two or more separate actions (for example search and then save, or two different things to find)?",
            criteria: {
              true: "Two or more distinct actions of different kinds, or one action whose result feeds another action.",
              false: "One action (even if applied to multiple items of the same kind). Reading or looking something up and then telling the answer is still one action.",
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
      const multi = extractNoul(parsed, "multi");
      const chatProb = 1 - needsTools;

      const kind = chatProb >= 0.75 ? "chat" : multi >= 0.5 ? "multi" : "single";
      return {
        kind,
        probabilities: { chat: chatProb, single: kind === "single" ? 1 : 0, multi },
        multi,
      };
    },
  },
};

export default variant;
