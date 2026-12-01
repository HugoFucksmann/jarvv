/**
 * eval/core/stages/read_selection.ts
 *
 * Etapa `read_selection`: elección de lecturas previas relevantes (`DECISION_PROMPTS.buildReadSelection`),
 * una pregunta `noul` por lectura (`r0`, `r1`...) con umbral `THRESHOLDS.readRelevance` (0.5).
 */

import { clip, isRecord, THRESHOLDS } from "../contract.ts";
import { LatencyGrader } from "../graders/common.ts";
import { ReadSelectionGrader } from "../graders/label.ts";
import type { ChoiceQ, DecisionRequest, NoulQ, ReadSelectionExpect, ReadSelectionOutput, ScoreQ } from "../types.ts";
import { DecisionParseError, extractNoul, parseAnswers } from "../variants/labels.ts";
import { checkRange01, NO, YES } from "./shared.ts";
import type { DecisionStageEntry } from "./types.ts";

const MAX_CANDIDATE_READS = 10;
const READ_TEXT_CHARS = 700;
const flat = (s: string): string => s.replace(/\s+/g, " ").trim();

function readKeys(req: DecisionRequest): string[] {
  return Object.keys(req.questions)
    .filter((k) => /^r\d+$/.test(k))
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}

const readLabel = (flags: readonly boolean[]): string => flags.map((v, i) => `r${i}=${v}`).join(",");

export const readSelectionStage: DecisionStageEntry<ReadSelectionOutput, ReadSelectionExpect> = {
  stageName: "read_selection",
  requestType: "decision",
  expectSpec: {
    keys: { expectedRelevant: "boolean[]", minProbability: "number", maxProbability: "number", answers: "object" },
    required: ["expectedRelevant"],
    validate(expectObj, errs, request) {
      checkRange01(expectObj, ["minProbability", "maxProbability"], errs);
      if (Array.isArray(expectObj.expectedRelevant) && isRecord(request) && isRecord(request.questions)) {
        const n = readKeys(request as unknown as DecisionRequest).length;
        if (expectObj.expectedRelevant.length !== n) {
          errs.push(`expect.expectedRelevant tiene ${expectObj.expectedRelevant.length} valores y el request trae ${n} lecturas.`);
        }
      }
    },
  },
  graders: [LatencyGrader, ReadSelectionGrader],
  buildRequest(sc, ov, h) {
    const at = sc.at ?? {};
    const task =
      at.task ??
      sc.steps?.find((s) => s.state === "running")?.instruction ??
      sc.steps?.at(-1)?.instruction ??
      sc.request;

    const reads = Array.isArray(at.reads)
      ? at.reads.slice(-MAX_CANDIDATE_READS).map((r) => ({ label: r.label, text: clip(flat(r.text), READ_TEXT_CHARS) }))
      : (sc.calls ?? [])
          .filter((c) => (c.kind ?? "read") === "read" && c.status === "ok" && c.verdict === "approved" && c.summary != null)
          .slice(-MAX_CANDIDATE_READS)
          .map((c) => ({
            label: `${c.tool} ${clip(JSON.stringify(c.args ?? {}), 100)}`,
            text: clip(flat(c.summary ?? ""), READ_TEXT_CHARS),
          }));

    if (reads.length === 0) {
      throw new Error("etapa 'read_selection': se requiere scenario.at.reads (arreglo {label, text}) o lecturas aprobadas en scenario.calls.");
    }
    return h.decision(
      h.effectivePrompts(ov).D.buildReadSelection({
        task: clip(flat(task), 600),
        reads,
      }),
    );
  },
  validateRequest(req, fc) {
    const rKeys = readKeys(req);
    if (rKeys.length === 0 || rKeys.some((k) => req.questions[k]?.type !== "noul")) {
      return "read_selection requiere preguntas noul r0, r1...";
    }
    const expected = (fc.expect as { expectedRelevant?: unknown }).expectedRelevant;
    if (Array.isArray(expected) && rKeys.length !== expected.length) {
      return `read_selection generó ${rKeys.length} preguntas y el caso espera ${expected.length}.`;
    }
    return null;
  },
  parseOutput(rawOutput: string, sentReq: DecisionRequest): ReadSelectionOutput {
    const answers = parseAnswers(rawOutput);
    const keys = readKeys(sentReq);
    if (keys.length === 0) throw new DecisionParseError("El request no trae preguntas de lectura (r0, r1…).");
    const probabilities = keys.map((k) => extractNoul(answers, k));
    return { probabilities, relevant: probabilities.map((p) => p >= THRESHOLDS.readRelevance) };
  },
  label(output, expect) {
    return {
      predicted: output ? readLabel(output.relevant) : null,
      expected: expect ? readLabel(expect.expectedRelevant) : null,
      rawScore: output?.probabilities[0] ?? null,
      probabilities: output ? Object.fromEntries(output.probabilities.map((p, i) => [`r${i}`, p])) : null,
    };
  },
  mainQuestionBindings(req, _canonicalExpected, expect) {
    const wants = expect.expectedRelevant ?? [];
    return readKeys(req)
      .filter((k) => req.questions[k]?.type === "noul")
      .map((question, i) => ({ question, expected: wants[i] === undefined ? null : wants[i] ? YES : NO }));
  },
  noulThreshold() {
    return THRESHOLDS.readRelevance;
  },
  oracleAnswer(key, q: ChoiceQ | NoulQ | ScoreQ, expect) {
    if (q.type !== "noul") return undefined;
    const m = /^r(\d+)$/.exec(key);
    if (!m || !Array.isArray(expect.expectedRelevant)) return undefined;
    return expect.expectedRelevant[Number(m[1])];
  },
};
