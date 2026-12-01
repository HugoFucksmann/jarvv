/**
 * eval/core/stages/d0.ts
 *
 * Etapa D0: primera consulta de la tarea reactiva (charla, una acción o varias).
 */

import { FIRST_QUERY_KINDS, FIRST_QUERY_MULTI_APPROVE, firstQueryKind, NOUL_APPROVE } from "../contract.ts";
import { LatencyGrader } from "../graders/common.ts";
import { D0LabelGrader } from "../graders/label.ts";
import type { ChoiceQ, D0Expect, D0Output, DecisionRequest, NoulQ, ScoreQ } from "../types.ts";
import { extractNoul, mainChoice, parseAnswers } from "../variants/labels.ts";
import { checkRange01, NO, YES } from "./shared.ts";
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
    const kind = req.questions.kind;
    if (kind?.type !== "choice") {
      return "d0 requiere pregunta choice 'kind'.";
    }
    for (const opt of FIRST_QUERY_KINDS) {
      if (!(opt in kind.criteria)) return `questions.kind.criteria debe incluir '${opt}'.`;
    }
    if (req.questions.multi?.type !== "noul") {
      return "d0 requiere pregunta noul 'multi'.";
    }
    return null;
  },
  parseOutput(rawOutput: string, sentReq: DecisionRequest): D0Output {
    const answers = parseAnswers(rawOutput);
    const { probabilities } = mainChoice("d0", "kind", answers, sentReq);
    const multi = sentReq.questions.multi?.type === "noul" ? extractNoul(answers, "multi") : 0;
    const kind = firstQueryKind(probabilities.chat, multi);
    return { kind, probabilities, multi };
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
    const bindings = [];
    if (req.questions.kind !== undefined) {
      bindings.push({ question: "kind", expected: canonicalExpected });
    }
    if (req.questions.multi !== undefined) {
      const expectedMulti = canonicalExpected === "multi" ? YES : canonicalExpected === "single" ? NO : null;
      bindings.push({ question: "multi", expected: expectedMulti });
    }
    return bindings;
  },
  noulThreshold(key) {
    return key === "multi" ? FIRST_QUERY_MULTI_APPROVE : NOUL_APPROVE;
  },
  oracleAnswer(key, q: ChoiceQ | NoulQ | ScoreQ, expect) {
    if (q.type === "noul") {
      return key === "multi" ? expect.expectedKind === "multi" : undefined;
    }
    return expect.expectedKind;
  },
};
