/** D5: instrucción que exige verificar cada parte del REQUEST contra `<obs>`. */
import { withInstructions } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "completion",
  name: "gh_instr_every_part",
  about: "Instrucción: chequear que cada acción pedida en REQUEST tenga un ok en `<obs>`.",
  questions: (c) =>
    withInstructions(
      c,
      "request_complete",
      "Check every part of the REQUEST against the completed observations. Is every requested action accomplished without pending steps or unrecovered errors?",
    ),
};

export default recipe;
