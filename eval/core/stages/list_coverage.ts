/**
 * eval/core/stages/list_coverage.ts
 *
 * Etapa `list_coverage`: cobertura de la primera lista de pendientes (`DECISION_PROMPTS.buildCoverage`),
 * pregunta `noul` (`covers`) con umbral `THRESHOLDS.completion.listCoverageClose` (0.99).
 */

import { THRESHOLDS } from "../contract.ts";
import { LatencyGrader } from "../graders/common.ts";
import { ListCoverageGrader } from "../graders/label.ts";
import type { ChoiceQ, ListCoverageExpect, ListCoverageOutput, NoulQ, ScoreQ } from "../types.ts";
import { extractNoul, parseAnswers } from "../variants/labels.ts";
import { checkRange01, NO, YES } from "./shared.ts";
import type { DecisionStageEntry } from "./types.ts";

const COVERAGE_KEY = "covers";
const flat = (s: string): string => s.replace(/\s+/g, " ").trim();

export const listCoverageStage: DecisionStageEntry<ListCoverageOutput, ListCoverageExpect> = {
  stageName: "list_coverage",
  requestType: "decision",
  expectSpec: {
    keys: { expectedCovers: "boolean", minProbability: "number", maxProbability: "number", answers: "object" },
    required: ["expectedCovers"],
    validate(expectObj, errs) {
      checkRange01(expectObj, ["minProbability", "maxProbability"], errs);
      if (expectObj.minProbability !== undefined && expectObj.expectedCovers === false) {
        errs.push("expect.minProbability contradice expectedCovers=false (la probabilidad medida es la de 'sí').");
      }
      if (expectObj.maxProbability !== undefined && expectObj.expectedCovers === true) {
        errs.push("expect.maxProbability contradice expectedCovers=true (la probabilidad medida es la de 'sí').");
      }
    },
  },
  graders: [LatencyGrader, ListCoverageGrader],
  buildRequest(sc, ov, h) {
    const at = sc.at ?? {};
    const list =
      at.list && at.list.length > 0
        ? at.list
        : at.previous && at.previous.length > 0
          ? at.previous
          : (sc.steps ?? []).map((s) => s.instruction ?? "").filter((x) => x.length > 0);
    if (list.length === 0) {
      throw new Error("etapa 'list_coverage': falta scenario.at.list (o steps con instruction).");
    }
    return h.decision(
      h.effectivePrompts(ov).D.buildCoverage({
        request: flat(sc.request),
        list,
      }),
    );
  },
  validateRequest(req) {
    if (req.questions[COVERAGE_KEY]?.type !== "noul") {
      return `list_coverage requiere pregunta noul '${COVERAGE_KEY}'.`;
    }
    return null;
  },
  parseOutput(rawOutput: string): ListCoverageOutput {
    const answers = parseAnswers(rawOutput);
    const probability = extractNoul(answers, COVERAGE_KEY);
    return { covers: probability >= THRESHOLDS.completion.listCoverageClose, probability };
  },
  label(output, expect) {
    return {
      predicted: output ? (output.covers ? YES : NO) : null,
      expected: expect ? (expect.expectedCovers ? YES : NO) : null,
      rawScore: output?.probability ?? null,
      probabilities: output ? { [COVERAGE_KEY]: output.probability } : null,
    };
  },
  mainQuestionBindings(req, canonicalExpected) {
    return req.questions[COVERAGE_KEY] === undefined ? [] : [{ question: COVERAGE_KEY, expected: canonicalExpected }];
  },
  noulThreshold() {
    return THRESHOLDS.completion.listCoverageClose;
  },
  oracleAnswer(key, q: ChoiceQ | NoulQ | ScoreQ, expect) {
    if (q.type !== "noul" || key !== COVERAGE_KEY) return undefined;
    return expect.expectedCovers;
  },
};
