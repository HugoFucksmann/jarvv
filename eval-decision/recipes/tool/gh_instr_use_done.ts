/** D2: instrucción que pide revisar `Done` y `Attempts` antes de elegir herramienta. */
import { withInstructions } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "tool",
  name: "gh_instr_use_done",
  about: "Instrucción: usar rutas/datos de Done y evitar herramientas fallidas.",
  questions: (c) =>
    withInstructions(
      c,
      "selected_tool",
      "Choose the best tool for the CURRENT step. Use paths or results from Done if available, and do not repeat a failed tool.",
    ),
};

export default recipe;
