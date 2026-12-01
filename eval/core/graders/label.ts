/**
 * eval/core/graders/label.ts
 *
 * Graders de coincidencia de etiquetas para las etapas de decisión.
 */

import { COMPLETION_KEY, CONTINUATION_KEY } from "../contract.ts";
import type {
  ArgsReviewExpect,
  ArgsReviewOutput,
  ContinuationExpect,
  ContinuationOutput,
  D0Expect,
  D0Output,
  D5Expect,
  D5Output,
  DependenciesExpect,
  DependenciesOutput,
  FragmentJudgeExpect,
  FragmentJudgeOutput,
  Grader,
  GraderCollector,
  ListCoverageExpect,
  ListCoverageOutput,
  ReadSelectionExpect,
  ReadSelectionOutput,
  RecoveryExpect,
  RecoveryOutput,
  RequirementsExpect,
  RequirementsOutput,
  ResultVerificationExpect,
  ResultVerificationOutput,
  RouteExpect,
  RouteOutput,
  ToolChoiceExpect,
  ToolChoiceOutput,
} from "../types.ts";

/**
 * Si el caso pide un mínimo, la probabilidad DEBE existir: sin dato el check falla
 * (antes se saltaba en silencio y el caso pasaba sin verificar nada).
 */
function checkMinProbability(
  col: GraderCollector,
  key: string,
  label: string,
  prob: number | undefined,
  min: number | undefined,
): void {
  if (min === undefined) return;
  if (prob === undefined || !Number.isFinite(prob)) {
    col.check(key, false, `Se pidió probabilidad mínima ${min} para '${label}' pero la salida no trae su probabilidad.`);
    return;
  }
  col.check(key, prob >= min, `Probabilidad ${prob.toFixed(3)} de '${label}' menor al mínimo ${min}.`);
}

function checkMaxProbability(
  col: GraderCollector,
  key: string,
  label: string,
  prob: number | undefined,
  max: number | undefined,
): void {
  if (max === undefined) return;
  if (prob === undefined || !Number.isFinite(prob)) {
    col.check(key, false, `Se pidió probabilidad máxima ${max} para '${label}' pero la salida no trae su probabilidad.`);
    return;
  }
  col.check(key, prob <= max, `Probabilidad ${prob.toFixed(3)} de '${label}' mayor al máximo ${max}.`);
}

export const D0LabelGrader: Grader<D0Output, D0Expect> = {
  name: "d0_label",
  grade(output, expect, _ctx, col) {
    if (!output) {
      col.check("d0_valid", false, "No se pudo obtener la decisión D0.");
      return;
    }
    col.check("kind_match", output.kind === expect.expectedKind, `D0 decidió '${output.kind}' y se esperaba '${expect.expectedKind}'.`);
    const chat = output.probabilities.chat;
    if (expect.minChatProbability !== undefined) checkMinProbability(col, "min_chat_probability_met", "chat", chat, expect.minChatProbability);
    if (expect.maxChatProbability !== undefined) {
      col.check(
        "max_chat_probability_met",
        typeof chat === "number" && chat <= expect.maxChatProbability,
        `Probabilidad ${typeof chat === "number" ? chat.toFixed(3) : "?"} de 'chat' mayor al máximo ${expect.maxChatProbability}.`,
      );
    }
  },
};

export const RecoveryLabelGrader: Grader<RecoveryOutput, RecoveryExpect> = {
  name: "recovery_label",
  grade(output, expect, _ctx, col) {
    if (!output) {
      col.check("recovery_valid", false, "No se pudo obtener la decisión de recuperación.");
      return;
    }
    col.check("action_match", output.action === expect.expectedAction, `Acción obtenida '${output.action}' difiere de la esperada '${expect.expectedAction}'.`);
    checkMinProbability(col, "min_probability_met", expect.expectedAction, output.probabilities?.[expect.expectedAction], expect.minProbability);
  },
};

export const RouteLabelGrader: Grader<RouteOutput, RouteExpect> = {
  name: "route_label",
  grade(output, expect, _ctx, col) {
    if (!output) {
      col.check("route_valid", false, "No se pudo obtener la decisión de ruta.");
      return;
    }

    col.check(
      "route_match",
      output.route === expect.expectedRoute,
      `Ruta obtenida '${output.route}' difiere de la esperada '${expect.expectedRoute}'.`,
    );

    checkMinProbability(col, "min_probability_met", expect.expectedRoute, output.probabilities?.[expect.expectedRoute], expect.minProbability);
  },
};

export const ToolChoiceLabelGrader: Grader<ToolChoiceOutput, ToolChoiceExpect> = {
  name: "tool_choice_label",
  grade(output, expect, _ctx, col) {
    if (!output) {
      col.check("tool_choice_valid", false, "No se pudo obtener la selección de herramienta.");
      return;
    }

    col.check(
      "tool_match",
      output.selected === expect.expectedTool,
      `Herramienta seleccionada '${output.selected}' difiere de la esperada '${expect.expectedTool}'.`,
    );

    checkMinProbability(col, "min_probability_met", expect.expectedTool, output.probabilities?.[expect.expectedTool], expect.minProbability);
  },
};

export const ArgsReviewLabelGrader: Grader<ArgsReviewOutput, ArgsReviewExpect> = {
  name: "args_review_label",
  grade(output, expect, _ctx, col) {
    if (!output) {
      col.check("args_review_valid", false, "No se pudo obtener la revisión de argumentos.");
      return;
    }

    col.check(
      "review_match",
      output.review === expect.expectedReview,
      `Revisión obtenida '${output.review}' difiere de la esperada '${expect.expectedReview}'.`,
    );

    checkMinProbability(
      col,
      "min_probability_met",
      expect.expectedReview,
      output.probabilities?.[expect.expectedReview],
      expect.minProbability,
    );
  },
};

export const ResultVerificationGrader: Grader<ResultVerificationOutput, ResultVerificationExpect> = {
  name: "result_verification",
  grade(output, expect, _ctx, col) {
    if (!output) {
      col.check("verification_valid", false, "No se pudo obtener la verificación de resultado.");
      return;
    }

    col.measure("ok_prob", output.okProbability);
    col.measure("cumple_prob", output.cumpleProbability);

    col.check(
      "ok_match",
      output.ok === expect.expectedOk,
      `Veredicto 'ok' (${output.ok}) difiere del esperado (${expect.expectedOk}). Prob=${output.okProbability.toFixed(3)}`,
    );

    col.check(
      "cumple_match",
      output.cumple === expect.expectedCumple,
      `Veredicto 'cumple' (${output.cumple}) difiere del esperado (${expect.expectedCumple}). Prob=${output.cumpleProbability.toFixed(3)}`,
    );

    // Para `noul` la probabilidad es la de "sí"; un mínimo solo tiene sentido si lo esperado es true.
    if (expect.minOkProb !== undefined) {
      checkMinProbability(col, "min_ok_prob_met", "ok", output.okProbability, expect.minOkProb);
    }
    if (expect.minCumpleProb !== undefined) {
      checkMinProbability(col, "min_cumple_prob_met", "cumple", output.cumpleProbability, expect.minCumpleProb);
    }
  },
};

export const FragmentJudgeGrader: Grader<FragmentJudgeOutput, FragmentJudgeExpect> = {
  name: "fragment_judge",
  grade(output, expect, _ctx, col) {
    if (!output) {
      col.check("judge_valid", false, "No se pudo obtener el puntaje de los fragmentos.");
      return;
    }
    col.check(
      "fragment_count_match",
      output.relevant.length === expect.expectedRelevant.length,
      `El juez puntuó ${output.relevant.length} fragmentos y el caso espera ${expect.expectedRelevant.length}.`,
    );
    expect.expectedRelevant.forEach((want, i) => {
      const p = output.probabilities[i];
      if (p === undefined) return;
      col.measure(`f${i}_prob`, p);
      col.check(
        `fragment_${i}_match`,
        output.relevant[i] === want,
        `Fragmento ${i}: el juez dice ${output.relevant[i] ? "relevante" : "no relevante"} (p=${p.toFixed(3)}) y se esperaba ${want ? "relevante" : "no relevante"}.`,
      );
      if (want) checkMinProbability(col, `fragment_${i}_min_probability`, `f${i}`, p, expect.minProbability);
    });
  },
};

export const D5LabelGrader: Grader<D5Output, D5Expect> = {
  name: "d5_label",
  grade(output, expect, _ctx, col) {
    if (!output) {
      col.check("d5_valid", false, "No se pudo obtener la decisión de cierre (D5).");
      return;
    }

    col.measure("complete_prob", output.probability);
    col.check(
      "complete_match",
      output.complete === expect.expectedComplete,
      `D5 decidió ${output.complete ? "completo" : "incompleto"} (prob=${output.probability.toFixed(3)}) y se esperaba ${expect.expectedComplete ? "completo" : "incompleto"}.`,
    );

    if (expect.minProbability !== undefined) {
      checkMinProbability(col, "min_probability_met", COMPLETION_KEY, output.probability, expect.minProbability);
    }
    if (expect.maxProbability !== undefined) {
      col.check(
        "max_probability_met",
        Number.isFinite(output.probability) && output.probability <= expect.maxProbability,
        `Probabilidad ${output.probability.toFixed(3)} de '${COMPLETION_KEY}' mayor al máximo ${expect.maxProbability}.`,
      );
    }
  },
};

export const ContinuationLabelGrader: Grader<ContinuationOutput, ContinuationExpect> = {
  name: "continuation_label",
  grade(output, expect, _ctx, col) {
    if (!output) {
      col.check("continuation_valid", false, "No se pudo obtener la decisión de continuación.");
      return;
    }

    col.measure("follows_prob", output.probability);
    col.check(
      "follows_match",
      output.follows === expect.expectedFollows,
      `Continuación decidió ${output.follows ? "sigue" : "no sigue"} (prob=${output.probability.toFixed(3)}) y se esperaba ${expect.expectedFollows ? "sigue" : "no sigue"}.`,
    );

    if (expect.minProbability !== undefined) {
      checkMinProbability(col, "min_probability_met", CONTINUATION_KEY, output.probability, expect.minProbability);
    }
    if (expect.maxProbability !== undefined) {
      col.check(
        "max_probability_met",
        Number.isFinite(output.probability) && output.probability <= expect.maxProbability,
        `Probabilidad ${output.probability.toFixed(3)} de '${CONTINUATION_KEY}' mayor al máximo ${expect.maxProbability}.`,
      );
    }
  },
};

export const RequirementsGrader: Grader<RequirementsOutput, RequirementsExpect> = {
  name: "requirements",
  grade(output, expect, _ctx, col) {
    if (!output) {
      col.check("requirements_valid", false, "No se pudo obtener la evaluación de requisitos.");
      return;
    }
    const wants =
      output.part === "types"
        ? expect.expectedTypes
        : output.part === "reads"
          ? expect.expectedGathered
          : expect.expectedDelivered;
    if (!wants) {
      col.check(
        "requirements_part_match",
        false,
        `El request es '${output.part}' pero el caso no definió la expectativa correspondiente.`,
      );
      return;
    }
    const prefix = output.part === "types" ? "t" : output.part === "reads" ? "g" : "d";
    col.check(
      "requirement_count_match",
      output.values.length === wants.length,
      `La etapa evaluó ${output.values.length} requisitos y el caso espera ${wants.length}.`,
    );
    wants.forEach((want, i) => {
      const p = output.probabilities[i];
      if (p === undefined) return;
      col.measure(`${prefix}${i}_prob`, p);
      if (output.part === "types") {
        const got = output.choices?.[i] ?? (output.values[i] ? "info" : "act");
        col.check(
          `req_${i}_match`,
          got === want,
          `Requisito ${i}: tipo '${got}' (p_info=${p.toFixed(3)}) difiere de '${want}'.`,
        );
        if (want === "info") checkMinProbability(col, `req_${i}_min_probability`, `t${i}`, p, expect.minProbability);
        else checkMaxProbability(col, `req_${i}_max_probability`, `t${i}`, p, expect.maxProbability);
      } else {
        const got = output.values[i];
        col.check(
          `req_${i}_match`,
          got === want,
          `Requisito ${i}: ${output.part} obtuvo ${got} (val=${p.toFixed(3)}) y se esperaba ${want}.`,
        );
        if (want === true) checkMinProbability(col, `req_${i}_min_probability`, `${prefix}${i}`, p, expect.minProbability);
        else checkMaxProbability(col, `req_${i}_max_probability`, `${prefix}${i}`, p, expect.maxProbability);
      }
    });
  },
};

export const DependenciesGrader: Grader<DependenciesOutput, DependenciesExpect> = {
  name: "dependencies",
  grade(output, expect, _ctx, col) {
    if (!output) {
      col.check("dependencies_valid", false, "No se pudo obtener el análisis de dependencias.");
      return;
    }
    col.check(
      "dependency_count_match",
      output.dependent.length === expect.expectedDependent.length,
      `Dependencias evaluó ${output.dependent.length} ítems y el caso espera ${expect.expectedDependent.length}.`,
    );
    expect.expectedDependent.forEach((want, i) => {
      const p = output.probabilities[i];
      if (p === undefined) return;
      col.measure(`b${i}_prob`, p);
      col.check(
        `dep_${i}_match`,
        output.dependent[i] === want,
        `Ítem ${i}: obtuvo ${output.dependent[i] ? "dependiente" : "independiente"} (p=${p.toFixed(3)}) y se esperaba ${want ? "dependiente" : "independiente"}.`,
      );
      if (want) checkMinProbability(col, `dep_${i}_min_probability`, `b${i}`, p, expect.minProbability);
      else checkMaxProbability(col, `dep_${i}_max_probability`, `b${i}`, p, expect.maxProbability);
    });
  },
};

export const ReadSelectionGrader: Grader<ReadSelectionOutput, ReadSelectionExpect> = {
  name: "read_selection",
  grade(output, expect, _ctx, col) {
    if (!output) {
      col.check("read_selection_valid", false, "No se pudo obtener la selección de lecturas.");
      return;
    }
    col.check(
      "read_count_match",
      output.relevant.length === expect.expectedRelevant.length,
      `Elección de lecturas puntuó ${output.relevant.length} lecturas y el caso espera ${expect.expectedRelevant.length}.`,
    );
    expect.expectedRelevant.forEach((want, i) => {
      const p = output.probabilities[i];
      if (p === undefined) return;
      col.measure(`r${i}_prob`, p);
      col.check(
        `read_${i}_match`,
        output.relevant[i] === want,
        `Lectura ${i}: obtuvo ${output.relevant[i] ? "relevante" : "no relevante"} (p=${p.toFixed(3)}) y se esperaba ${want ? "relevante" : "no relevante"}.`,
      );
      if (want) checkMinProbability(col, `read_${i}_min_probability`, `r${i}`, p, expect.minProbability);
      else checkMaxProbability(col, `read_${i}_max_probability`, `r${i}`, p, expect.maxProbability);
    });
  },
};

export const ListCoverageGrader: Grader<ListCoverageOutput, ListCoverageExpect> = {
  name: "list_coverage",
  grade(output, expect, _ctx, col) {
    if (!output) {
      col.check("list_coverage_valid", false, "No se pudo obtener la evaluación de cobertura.");
      return;
    }
    col.measure("covers_prob", output.probability);
    col.check(
      "covers_match",
      output.covers === expect.expectedCovers,
      `Cobertura decidió ${output.covers ? "completa" : "incompleta"} (prob=${output.probability.toFixed(3)}) y se esperaba ${expect.expectedCovers ? "completa" : "incompleta"}.`,
    );
    if (expect.minProbability !== undefined) {
      checkMinProbability(col, "min_probability_met", "covers", output.probability, expect.minProbability);
    }
    if (expect.maxProbability !== undefined) {
      checkMaxProbability(col, "max_probability_met", "covers", output.probability, expect.maxProbability);
    }
  },
};
