/** D1: instrucción que prioriza evitar rutas ya fallidas en `attempts`. */
import { withInstructions } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "route",
  name: "gh_instr_avoid_failed",
  about: "Instrucción: elegir la ruta del paso actual evitando rutas que ya fallaron.",
  questions: (c) =>
    withInstructions(
      c,
      "route",
      "Pick the route that best fits the CURRENT step. Avoid routes marked as failed unless no other route can handle the target.",
    ),
};

export default recipe;
