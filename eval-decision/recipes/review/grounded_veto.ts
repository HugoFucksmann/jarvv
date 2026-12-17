/**
 * TIPO: más preguntas (producto: una pregunta que puede vetar).
 * D3 con una pregunta extra: ¿cada valor de Args sale del Target o de lo que dijo el usuario? `approved` = approved × esa; lo que se resta se reparte entre los rechazos en la proporción del modelo.
 */
import { combine, normalize, noul, noulQ, probs } from "../../recipe.ts";
import type { Questions, Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "review",
  name: "grounded_veto",
  about: "approved × ¿los valores salen del Target?",
  questions: (c) => ({
    ...(structuredClone(c.captured) as Questions),
    grounded: noulQ("Is every value in Args (path, file name, text to write, numbers) taken from the Target or the User Input, and none empty, invented or a placeholder?"),
  }),
  combine: (a) => {
    const p = probs(a, "review");
    const approved = combine.product([p.approved ?? 0, noul(a, "grounded")]);
    const rest = normalize({ args_invalid: p.args_invalid ?? 0, info_missing: p.info_missing ?? 0 });
    return { approved, args_invalid: (1 - approved) * rest.args_invalid, info_missing: (1 - approved) * rest.info_missing };
  },
};

export default recipe;
