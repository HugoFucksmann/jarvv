/** R2: instrucción que pregunta si alguna herramienta restante puede resolver o desbloquear el paso. */
import { withInstructions } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "tool_switch",
  name: "gh_instr_viable",
  about: "Instrucción: ¿queda alguna herramienta en esta ruta que pueda resolver o desbloquear el paso?",
  questions: (c) =>
    withInstructions(
      c,
      "selected_tool",
      "Without the excluded tools, pick a remaining tool ONLY if it can still accomplish or unblock the current step; otherwise switch route.",
    ),
};

export default recipe;
