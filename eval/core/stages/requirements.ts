/**
 * eval/core/stages/requirements.ts
 *
 * Etapa `requirements` (libro de requisitos): subconsultas `types` (`t*`, choice info|act),
 * `reads` (`g*`, noul) y `deliverable` (`d*`, score sobre DELIVERED_LEVELS).
 */

import { clip, isRecord, THRESHOLDS } from "../contract.ts";
import { LatencyGrader } from "../graders/common.ts";
import { RequirementsGrader } from "../graders/label.ts";
import type { ChoiceQ, DecisionRequest, NoulQ, RequirementsExpect, RequirementsOutput, ScoreQ } from "../types.ts";
import { DecisionParseError, extractChoice, extractNoul, extractUpperMass, parseAnswers } from "../variants/labels.ts";
import { checkRange01, NO, YES } from "./shared.ts";
import type { DecisionStageEntry } from "./types.ts";

const MAX_REQUIREMENTS = 6;
const MAX_READS = 6;
const flat = (s: string): string => s.replace(/\s+/g, " ").trim();

function prefixedKeys(req: DecisionRequest, prefix: "t" | "g" | "d"): string[] {
  const re = new RegExp(`^${prefix}(\\d+)$`);
  return Object.keys(req.questions)
    .filter((k) => re.test(k))
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}

function detectPart(req: DecisionRequest): { part: "types" | "reads" | "deliverable"; keys: string[] } {
  const t = prefixedKeys(req, "t");
  if (t.length > 0) return { part: "types", keys: t };
  const g = prefixedKeys(req, "g");
  if (g.length > 0) return { part: "reads", keys: g };
  const d = prefixedKeys(req, "d");
  if (d.length > 0) return { part: "deliverable", keys: d };
  throw new DecisionParseError("El request de 'requirements' no trae preguntas t*, g* ni d*.");
}

function formatPartLabel(part: "types" | "reads" | "deliverable", values: readonly boolean[], choices?: readonly ("info" | "act")[]): string {
  const prefix = part === "types" ? "t" : part === "reads" ? "g" : "d";
  return values.map((v, i) => `${prefix}${i}=${part === "types" ? (choices?.[i] ?? (v ? "info" : "act")) : v}`).join(",");
}

export const requirementsStage: DecisionStageEntry<RequirementsOutput, RequirementsExpect> = {
  stageName: "requirements",
  requestType: "decision",
  expectSpec: {
    keys: {
      expectedTypes: "string[]",
      expectedGathered: "boolean[]",
      expectedDelivered: "boolean[]",
      minProbability: "number",
      maxProbability: "number",
      answers: "object",
    },
    atLeastOne: ["expectedTypes", "expectedGathered", "expectedDelivered"],
    validate(expectObj, errs, request) {
      checkRange01(expectObj, ["minProbability", "maxProbability"], errs);
      if (Array.isArray(expectObj.expectedTypes)) {
        for (const t of expectObj.expectedTypes) {
          if (t !== "info" && t !== "act") {
            errs.push(`expect.expectedTypes contiene '${String(t)}' (válidos: info, act).`);
          }
        }
      }
      if (isRecord(request) && isRecord(request.questions)) {
        const req = request as unknown as DecisionRequest;
        const t = prefixedKeys(req, "t");
        const g = prefixedKeys(req, "g");
        const d = prefixedKeys(req, "d");
        if (t.length > 0) {
          if (!Array.isArray(expectObj.expectedTypes)) {
            errs.push("El request es 'types' pero falta expect.expectedTypes.");
          } else if (expectObj.expectedTypes.length !== t.length) {
            errs.push(`expect.expectedTypes tiene ${expectObj.expectedTypes.length} valores y el request trae ${t.length} requisitos.`);
          }
        } else if (g.length > 0) {
          if (!Array.isArray(expectObj.expectedGathered)) {
            errs.push("El request es 'reads' pero falta expect.expectedGathered.");
          } else if (expectObj.expectedGathered.length !== g.length) {
            errs.push(`expect.expectedGathered tiene ${expectObj.expectedGathered.length} valores y el request trae ${g.length} requisitos.`);
          }
        } else if (d.length > 0) {
          if (!Array.isArray(expectObj.expectedDelivered)) {
            errs.push("El request es 'deliverable' pero falta expect.expectedDelivered.");
          } else if (expectObj.expectedDelivered.length !== d.length) {
            errs.push(`expect.expectedDelivered tiene ${expectObj.expectedDelivered.length} valores y el request trae ${d.length} requisitos.`);
          }
        }
      }
    },
  },
  graders: [LatencyGrader, RequirementsGrader],
  buildRequest(sc, ov, h) {
    const at = sc.at ?? {};
    const rawReqs =
      at.requirements && at.requirements.length > 0
        ? at.requirements
        : (sc.steps ?? []).map((s) => s.instruction ?? "").filter((x) => x.length > 0);
    if (rawReqs.length === 0) {
      throw new Error("etapa 'requirements': falta scenario.at.requirements.");
    }
    const requirements = rawReqs.slice(0, MAX_REQUIREMENTS);

    let reads: string;
    if (typeof at.reads === "string") {
      reads = at.reads;
    } else if (Array.isArray(at.reads)) {
      const lines = at.reads.slice(-MAX_READS).map((r) => `- ${r.label} => ${clip(flat(r.text), 350)}`);
      reads = lines.length > 0 ? lines.join("\n") : "(none)";
    } else {
      const fromCalls = (sc.calls ?? [])
        .filter((c) => (c.kind ?? "read") === "read" && c.status === "ok" && c.verdict !== "rejected" && c.summary != null)
        .slice(-MAX_READS)
        .map((c) => `- ${c.tool} ${clip(JSON.stringify(c.args ?? {}), 120)} => ${clip(flat(c.summary ?? ""), 350)}`);
      reads = fromCalls.length > 0 ? fromCalls.join("\n") : "(none)";
    }

    const deliverable = at.deliverable !== undefined ? at.deliverable : null;
    const part = at.part ?? (deliverable !== null ? "deliverable" : at.reads !== undefined ? "reads" : "types");

    const built = h.effectivePrompts(ov).D.buildRequirementsCheck({
      requirements,
      request: clip(flat(sc.request), 600),
      reads,
      deliverable,
    });

    const selected = part === "types" ? built.types : part === "reads" ? built.reads : built.deliverable;
    if (selected === null) {
      throw new Error("etapa 'requirements': at.part='deliverable' requiere scenario.at.deliverable no nulo.");
    }
    return h.decision(selected);
  },
  validateRequest(req, fc) {
    const keys = Object.keys(req.questions);
    const t = prefixedKeys(req, "t");
    const g = prefixedKeys(req, "g");
    const d = prefixedKeys(req, "d");
    const nonEmpty = [t.length > 0, g.length > 0, d.length > 0].filter(Boolean).length;
    if (nonEmpty !== 1) {
      return "requirements requiere preguntas homogéneas de un solo tipo: t0.., g0.. o d0..";
    }
    if (t.length > 0) {
      if (t.length !== keys.filter((k) => /^[tgd]\d+$/.test(k)).length || t.some((k) => req.questions[k]?.type !== "choice")) {
        return "requirements (types) requiere preguntas choice t0, t1...";
      }
      for (const k of t) {
        const q = req.questions[k] as ChoiceQ;
        if (!("info" in q.criteria) || !("act" in q.criteria)) {
          return `requirements: '${k}' debe ofrecer opciones 'info' y 'act'.`;
        }
      }
      const exp = (fc.expect as RequirementsExpect).expectedTypes;
      if (Array.isArray(exp) && exp.length !== t.length) {
        return `requirements generó ${t.length} preguntas y el caso espera ${exp.length}.`;
      }
    } else if (g.length > 0) {
      if (g.some((k) => req.questions[k]?.type !== "noul")) {
        return "requirements (reads) requiere preguntas noul g0, g1...";
      }
      const exp = (fc.expect as RequirementsExpect).expectedGathered;
      if (Array.isArray(exp) && exp.length !== g.length) {
        return `requirements generó ${g.length} preguntas y el caso espera ${exp.length}.`;
      }
    } else {
      if (d.some((k) => req.questions[k]?.type !== "score" || (req.questions[k] as ScoreQ).criteria.length < 2)) {
        return "requirements (deliverable) requiere preguntas score d0, d1...";
      }
      const exp = (fc.expect as RequirementsExpect).expectedDelivered;
      if (Array.isArray(exp) && exp.length !== d.length) {
        return `requirements generó ${d.length} preguntas y el caso espera ${exp.length}.`;
      }
    }
    return null;
  },
  parseOutput(rawOutput: string, sentReq: DecisionRequest): RequirementsOutput {
    const answers = parseAnswers(rawOutput);
    const { part, keys } = detectPart(sentReq);

    if (part === "types") {
      const probabilities: number[] = [];
      const choices: Array<"info" | "act"> = [];
      const values: boolean[] = [];
      for (const k of keys) {
        const q = sentReq.questions[k] as ChoiceQ;
        const res = extractChoice(answers, k, q.criteria);
        const infoProb = res.probabilities.info ?? (res.choice === "info" ? 1 : 0);
        const isInfo = infoProb >= THRESHOLDS.requirements.info;
        probabilities.push(infoProb);
        choices.push(isInfo ? "info" : "act");
        values.push(isInfo);
      }
      return { part, values, choices, probabilities };
    }

    if (part === "reads") {
      const probabilities = keys.map((k) => extractNoul(answers, k));
      return { part, probabilities, values: probabilities.map((p) => p >= THRESHOLDS.requirements.gathered) };
    }

    const probabilities = keys.map((k) => extractUpperMass(answers, k, (sentReq.questions[k] as ScoreQ).criteria));
    return { part, probabilities, values: probabilities.map((m) => m >= THRESHOLDS.requirements.delivered) };
  },
  label(output, expect) {
    let expected: string | null = null;
    if (expect?.expectedTypes) expected = expect.expectedTypes.map((v, i) => `t${i}=${v}`).join(",");
    else if (expect?.expectedGathered) expected = expect.expectedGathered.map((v, i) => `g${i}=${v}`).join(",");
    else if (expect?.expectedDelivered) expected = expect.expectedDelivered.map((v, i) => `d${i}=${v}`).join(",");

    const prefix = output ? (output.part === "types" ? "t" : output.part === "reads" ? "g" : "d") : "";
    return {
      predicted: output ? formatPartLabel(output.part, output.values, output.choices) : null,
      expected,
      rawScore: output?.probabilities[0] ?? null,
      probabilities: output ? Object.fromEntries(output.probabilities.map((p, i) => [`${prefix}${i}`, p])) : null,
    };
  },
  mainQuestionBindings(req, _canonicalExpected, expect) {
    const t = prefixedKeys(req, "t");
    if (t.length > 0) {
      const wants = expect.expectedTypes ?? [];
      return t
        .filter((k) => req.questions[k]?.type === "choice")
        .map((question, i) => ({ question, expected: wants[i] ?? null }));
    }
    const g = prefixedKeys(req, "g");
    if (g.length > 0) {
      const wants = expect.expectedGathered ?? [];
      return g
        .filter((k) => req.questions[k]?.type === "noul")
        .map((question, i) => ({ question, expected: wants[i] === undefined ? null : wants[i] ? YES : NO }));
    }
    const d = prefixedKeys(req, "d");
    const wants = expect.expectedDelivered ?? [];
    return d
      .filter((k) => req.questions[k]?.type === "score")
      .map((question, i) => ({
        question,
        expected: null,
        match: (res) => {
          const want = wants[i];
          if (want === undefined) return null;
          return res.answer !== null && res.upperMass !== undefined && (res.upperMass >= THRESHOLDS.requirements.delivered) === want;
        },
      }));
  },
  noulThreshold() {
    return THRESHOLDS.requirements.gathered;
  },
  oracleAnswer(key, q: ChoiceQ | NoulQ | ScoreQ, expect) {
    const t = /^t(\d+)$/.exec(key);
    if (t && q.type === "choice") return expect.expectedTypes?.[Number(t[1])];
    const g = /^g(\d+)$/.exec(key);
    if (g && q.type === "noul") return expect.expectedGathered?.[Number(g[1])];
    const d = /^d(\d+)$/.exec(key);
    if (d && q.type === "score") {
      const want = expect.expectedDelivered?.[Number(d[1])];
      if (want === undefined) return undefined;
      return want ? q.criteria.length - 1 : 0;
    }
    return undefined;
  },
};
