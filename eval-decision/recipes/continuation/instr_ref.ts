/**
 * TIPO: texto (instrucción).
 * Seguimiento con otra instrucción, centrada en las palabras que remiten a la tarea anterior.
 */
import { withInstructions } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "continuation",
  name: "instr_ref",
  about: "Instrucción: ¿el pedido nuevo nombra algo de la tarea anterior sin decir qué es?",
  questions: (c) =>
    withInstructions(c, "follow", "Does the new request point to something from the previous task without naming it fully (the file, the result, \"the notes\", \"it\", \"the first one\"), or continue it (\"also\", \"now\", \"and tomorrow?\")?"),
};

export default recipe;
