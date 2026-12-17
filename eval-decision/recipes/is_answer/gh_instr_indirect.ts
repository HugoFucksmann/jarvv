/** is_answer: instrucción que incluye respuestas indirectas o negativas que cierran la pregunta. */
import { withInstructions } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "is_answer",
  name: "gh_instr_indirect",
  about: "Instrucción: aceptar respuestas indirectas o negativas que responden la pregunta.",
  questions: (c) =>
    withInstructions(
      c,
      "answers",
      "Does the user's message answer the open question (including brief confirmations, 'no need', or indirect choices), rather than changing the subject or giving a new unrelated command?",
    ),
};

export default recipe;
