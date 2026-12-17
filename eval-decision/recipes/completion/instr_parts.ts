/**
 * TIPO: texto (instrucción).
 * D5 con una instrucción que pide revisar cada parte del pedido contra DONE (las acciones de guardar, mover o copiar tienen que aparecer hechas).
 */
import { withInstructions } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "completion",
  name: "instr_parts",
  about: "Instrucción: revisar cada parte, incluidas las de guardar, mover o copiar.",
  questions: (c) =>
    withInstructions(c, "request_complete", "Go through each part of REQUEST (each thing to find, save, move, copy or open). Using only DONE, is every part done? False if any is missing."),
};

export default recipe;
