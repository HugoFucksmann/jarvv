import type { Variant } from "../../core/variants/types.ts";
import { extractNoul } from "../../core/variants/labels.ts";
import type { ParsedAnswer } from "../../core/variants/labels.ts";

const variant: Variant = {
  name: "d0_nc_v3 short",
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
              true: "Act on files, web, terminal, or apps.",
              false: "Answer, explain, or describe only.",
            },
          },
          multiple_distinct_goals: {
            type: "noul",
            instructions: "Are there two or more goals of different kinds, or does step 2 need step 1's output?",
            criteria: {
              true: "Different-kind actions chained together.",
              false: "One goal, even if it touches multiple items of the same kind.",
            },
          },
        },
      }),
    },
  },
  resolve: {
    d0: (answers) => {
      const parsed = answers as Record<string, ParsedAnswer>;
      const doP   = extractNoul(parsed, "do_something");
      const multi = extractNoul(parsed, "multiple_distinct_goals");
      const chatProb = 1 - doP;
      const kind = chatProb >= 0.7 ? "chat" : multi >= 0.5 ? "multi" : "single";
      return { kind, probabilities: { chat: chatProb, single: kind === "single" ? 1 : 0, multi }, multi };
    },
  },
};

export default variant;
