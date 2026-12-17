/**
 * TIPO: texto (instrucción).
 * D2 con la instrucción de prod más una regla: agregar al final de un archivo es `write_file` en modo append; `edit_file` solo reemplaza texto que ya está.
 */
import { withInstructions } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "tool",
  name: "instr_append",
  about: "Instrucción + regla de append.",
  questions: (c) =>
    withInstructions(c, "selected_tool", "Choose the tool that directly accomplishes the step instruction. To add text at the end of an existing file use write_file (mode append); edit_file only replaces text already in the file."),
};

export default recipe;
