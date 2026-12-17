/**
 * TIPO: texto (instrucción de una de las preguntas).
 * D4 con otra instrucción para `cumple`, con los casos que hoy pasan: otro tema, una copia en vez de mover, una salida vacía.
 */
import { withInstructions } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "verify",
  name: "instr_cumple",
  about: "Instrucción de cumple con ejemplos de lo que no cumple.",
  questions: (c) =>
    withInstructions(c, "cumple", "Does this result do exactly what the step asks? Results about another topic, a copy when the step says move, or an empty output do not."),
};

export default recipe;
