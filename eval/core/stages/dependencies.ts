/**
 * eval/core/stages/dependencies.ts
 *
 * Etapa `dependencies`: tras un ítem fallido (`blocked`), evalúa `DECISION_PROMPTS.buildDependencies`
 * (`b0`, `b1`... `noul`) con umbral `THRESHOLDS.dependency` (0.5).
 */

import { clip, isRecord, THRESHOLDS } from "../contract.ts";
import { LatencyGrader } from "../graders/common.ts";
import { DependenciesGrader } from "../graders/label.ts";
import type { ChoiceQ, DecisionRequest, DependenciesExpect, DependenciesOutput, NoulQ, ScoreQ } from "../types.ts";
import { DecisionParseError, extractNoul, parseAnswers } from "../variants/labels.ts";
import { checkRange01, NO, YES } from "./shared.ts";
import type { DecisionStageEntry } from "./types.ts";

const MAX_DEPENDENCY_ITEMS = 8;
const flat = (s: string): string => s.replace(/\s+/g, " ").trim();

function dependencyKeys(req: DecisionRequest): string[] {
  return Object.keys(req.questions)
    .filter((k) => /^b\d+$/.test(k))
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}

const depLabel = (flags: readonly boolean[]): string => flags.map((v, i) => `b${i}=${v}`).join(",");

export const dependenciesStage: DecisionStageEntry<DependenciesOutput, DependenciesExpect> = {
  stageName: "dependencies",
  requestType: "decision",
  expectSpec: {
    keys: { expectedDependent: "boolean[]", minProbability: "number", maxProbability: "number", answers: "object" },
    required: ["expectedDependent"],
    validate(expectObj, errs, request) {
      checkRange01(expectObj, ["minProbability", "maxProbability"], errs);
      if (Array.isArray(expectObj.expectedDependent) && isRecord(request) && isRecord(request.questions)) {
        const n = dependencyKeys(request as unknown as DecisionRequest).length;
        if (expectObj.expectedDependent.length !== n) {
          errs.push(`expect.expectedDependent tiene ${expectObj.expectedDependent.length} valores y el request trae ${n} ítems.`);
        }
      }
    },
  },
  graders: [LatencyGrader, DependenciesGrader],
  buildRequest(sc, ov, h) {
    const at = sc.at ?? {};
    const blocked = at.blocked ?? at.previous?.[0];
    const rawItems = at.items ?? (at.previous && at.previous.length > 1 ? at.previous.slice(1) : undefined);
    if (!blocked || !rawItems || rawItems.length === 0) {
      throw new Error("etapa 'dependencies': se requieren scenario.at.blocked y scenario.at.items (al menos 1 ítem).");
    }
    const items = rawItems.slice(0, MAX_DEPENDENCY_ITEMS);
    return h.decision(
      h.effectivePrompts(ov).D.buildDependencies({
        request: clip(flat(sc.request), 600),
        blocked,
        items,
      }),
    );
  },
  validateRequest(req, fc) {
    const bKeys = dependencyKeys(req);
    if (bKeys.length === 0 || bKeys.some((k) => req.questions[k]?.type !== "noul")) {
      return "dependencies requiere preguntas noul b0, b1...";
    }
    const expected = (fc.expect as { expectedDependent?: unknown }).expectedDependent;
    if (Array.isArray(expected) && bKeys.length !== expected.length) {
      return `dependencies generó ${bKeys.length} preguntas y el caso espera ${expected.length}.`;
    }
    return null;
  },
  parseOutput(rawOutput: string, sentReq: DecisionRequest): DependenciesOutput {
    const answers = parseAnswers(rawOutput);
    const keys = dependencyKeys(sentReq);
    if (keys.length === 0) throw new DecisionParseError("El request no trae preguntas de dependencia (b0, b1…).");
    const probabilities = keys.map((k) => extractNoul(answers, k));
    return { probabilities, dependent: probabilities.map((p) => p >= THRESHOLDS.dependency) };
  },
  label(output, expect) {
    return {
      predicted: output ? depLabel(output.dependent) : null,
      expected: expect ? depLabel(expect.expectedDependent) : null,
      rawScore: output?.probabilities[0] ?? null,
      probabilities: output ? Object.fromEntries(output.probabilities.map((p, i) => [`b${i}`, p])) : null,
    };
  },
  mainQuestionBindings(req, _canonicalExpected, expect) {
    const wants = expect.expectedDependent ?? [];
    return dependencyKeys(req)
      .filter((k) => req.questions[k]?.type === "noul")
      .map((question, i) => ({ question, expected: wants[i] === undefined ? null : wants[i] ? YES : NO }));
  },
  noulThreshold() {
    return THRESHOLDS.dependency;
  },
  oracleAnswer(key, q: ChoiceQ | NoulQ | ScoreQ, expect) {
    if (q.type !== "noul") return undefined;
    const m = /^b(\d+)$/.exec(key);
    if (!m || !Array.isArray(expect.expectedDependent)) return undefined;
    return expect.expectedDependent[Number(m[1])];
  },
};
