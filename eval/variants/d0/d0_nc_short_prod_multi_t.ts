import type { Variant } from "../../core/variants/types.ts";
import { extractNoul } from "../../core/variants/labels.ts";
import type { ParsedAnswer } from "../../core/variants/labels.ts";

const variant: Variant = {
  name: "d0_nc_short_prod_multi_t",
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
              true: "The request asks for two or more different things to do or find (several items, or steps joined by 'and', 'then' or commas), or one action whose result feeds another action.",
              false: "The request asks for exactly one thing to do or find. Reading or looking something up and then telling the answer is still one action.",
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

      const kind = chatProb >= 0.75 ? "chat" : multi >= 0.65 ? "multi" : "single";
      return {
        kind,
        probabilities: { chat: chatProb, single: kind === "single" ? 1 : 0, multi },
        multi,
      };
    },
  },
};

export default variant;
