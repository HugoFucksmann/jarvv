import type { Variant } from "../../core/variants/types.ts";
import { extractNoul } from "../../core/variants/labels.ts";
import type { ParsedAnswer } from "../../core/variants/labels.ts";

const d0_noul_cascade: Variant = {
  name: "d0_noul_cascade",
  mode: "structure",
  prompts: {
    DECISION_PROMPTS: {
      buildFirstQuery: ({ request }) => ({
        state: `Request: ${request}`,
        questions: {
          needs_tools: {
            type: "noul",
            instructions:
              "Does this request require using tools (searching the web, reading/writing files, running commands, or controlling the computer) rather than just chatting or answering from general knowledge?",
            criteria: {
              true: "The user wants to look something up, check files, run a command, open an app, or perform an action on the PC or web.",
              false: "It is a greeting, thanks, small talk, or a general knowledge question that needs no tools.",
            },
          },
          multiple_actions: {
            type: "noul",
            instructions:
              "Does this request ask for two or more separate actions, or one action whose result is needed for a second action?",
            criteria: {
              true: "Two or more distinct tasks, multiple items, or chained steps (e.g. search and then save).",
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
