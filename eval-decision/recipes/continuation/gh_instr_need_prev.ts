/** Continuation: instrucción enfocada en si el mensaje necesita el contexto previo para entenderse. */
import { withInstructions } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "continuation",
  name: "gh_instr_need_prev",
  about: "Instrucción: ¿el pedido depende del intercambio anterior para resolverse?",
  questions: (c) =>
    withInstructions(
      c,
      "follow",
      "Does the new message rely on the previous request or answer (pronouns, corrections, 'the first one', or implicit topic) to make sense?",
    ),
};

export default recipe;
