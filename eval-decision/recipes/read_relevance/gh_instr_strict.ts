/** read_relevance: instrucción que pide ignorar lecturas vacías, de error o de otro archivo/tema. */
import { withInstructions } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "read_relevance",
  name: "gh_instr_strict",
  about: "Instrucción: marcar relevante solo si aporta datos útiles para la tarea.",
  questions: (c) =>
    withInstructions(
      c,
      "relevant",
      "Is this read useful for accomplishing the task? Ignore empty outputs, errors, 0 matches, or data from an unrelated file or topic.",
    ),
};

export default recipe;
