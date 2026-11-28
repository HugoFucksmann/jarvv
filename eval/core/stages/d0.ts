/**
 * eval/core/stages/d0.ts
 *
 * Etapa D0: primera consulta de la tarea reactiva (charla, una acción o varias).
 */

import { FIRST_QUERY_KINDS, firstQueryKind } from "../contract.ts";
import { LatencyGrader } from "../graders/common.ts";
import { D0LabelGrader } from "../graders/label.ts";
import type { ChoiceQ, D0Expect, D0Output, DecisionRequest, NoulQ } from "../types.ts";
import { extractNoul, mainChoice, parseAnswers } from "../variants/labels.ts";
import { checkRange01 } from "./shared.ts";
import type { DecisionStageEntry } from "./types.ts";

export const d0Stage: DecisionStageEntry<D0Output, D0Expect> = {
  stageName: "d0",
  requestType: "decision",
  expectSpec: {
    keys: { expectedKind: "string", minChatProbability: "number", maxChatProbability: "number", answers: "object" },
    required: ["expectedKind"],
    enums: { expectedKind: FIRST_QUERY_KINDS as readonly string[] },
    validate(expectObj, errs) {
      checkRange01(expectObj, ["minChatProbability", "maxChatProbability"], errs);
    },
  },
  graders: [LatencyGrader, D0LabelGrader],
  buildRequest(sc, ov, h) {
    // La primera consulta de la tarea: solo la solicitud, sin contexto (como `Decision20Engine.firstQuery`).
    if (sc.mode !== "reactive") throw new Error("etapa 'd0': la primera consulta solo existe en modo reactivo.");
    return h.decision(h.effectivePrompts(ov).D.buildFirstQuery({ request: sc.request }));
  },
  validateRequest(req) {
    if (req.questions.needs_tools?.type !== "noul") {
      return "d0 requiere pregunta noul 'needs_tools'.";
    }
    if (req.questions.multi?.type !== "noul") {
      return "d0 requiere pregunta noul 'multi'.";
    }
    return null;
  },
  parseOutput(rawOutput: string, sentReq: DecisionRequest): D0Output {
    const answers = parseAnswers(rawOutput);
    const needsTools = extractNoul(answers, "needs_tools");
    const multi = sentReq.questions.multi?.type === "noul" ? extractNoul(answers, "multi") : 0;
    const chatProb = 1 - needsTools;
    const kind = chatProb >= 0.75 ? "chat" : multi >= 0.65 ? "multi" : "single";
    return { kind, probabilities: { chat: chatProb, single: kind === "single" ? 1 : 0, multi }, multi };
  },
  label(output, expect) {
    const predicted = output?.kind ?? null;
    return {
      predicted,
      expected: expect?.expectedKind ?? null,
      rawScore: output ? (output.probabilities.chat ?? null) : null,
      probabilities: output?.probabilities ?? null,
    };
  },
  mainQuestionBindings(req, canonicalExpected) {
    return req.questions.needs_tools === undefined ? [] : [{ question: "needs_tools", expected: canonicalExpected === "chat" ? "false" : "true" }];
  },
  oracleAnswer(key, q: ChoiceQ | NoulQ, expect) {
    if (q.type === "noul") {
      if (key === "needs_tools") return expect.expectedKind !== "chat";
      return key === "multi" ? expect.expectedKind === "multi" : undefined;
    }
    return expect.expectedKind;
  },
};
