/** dependency: instrucción enfocada en si el ítem necesita el output o efecto del paso bloqueado. */
import { withInstructions } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "dependency",
  name: "gh_instr_needs_output",
  about: "Instrucción: ¿el ítem necesita el dato o archivo creado por el paso bloqueado?",
  questions: (c) =>
    withInstructions(
      c,
      "needs",
      "Does this item require the data, file, or folder produced by the blocked step in order to run? If it can run on its own, it is independent.",
    ),
};

export default recipe;
