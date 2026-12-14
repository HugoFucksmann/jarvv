/** D1 con otra instrucción: pregunta por el objeto sobre el que actúa el paso (los criterios ya describen rutas por su objeto). Solo cambia el texto. */
import { withInstructions } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "route",
  name: "instr_object",
  about: "Instrucción: qué objeto toca el paso actual.",
  questions: (c) =>
    withInstructions(
      c,
      "route",
      "What does the CURRENT step act on? Pick the route whose object matches. If the step names a tool, command, URL or path, follow it.",
    ),
};

export default recipe;
