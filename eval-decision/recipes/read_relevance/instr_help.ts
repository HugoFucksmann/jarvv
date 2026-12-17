/**
 * TIPO: texto (última línea de la instrucción).
 * Lecturas con otra pregunta, conservando la lectura con `withLastLine`: cuenta también el archivo que el paso cambia o contra lo que tiene que comparar.
 */
import { withLastLine } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "read_relevance",
  name: "instr_help",
  about: "Pregunta: ¿esta lectura ayuda a hacer o a verificar la tarea?",
  questions: (c) => withLastLine(c, "relevant", "Would this READ help to do or to check this TASK (its data, the file it changes, or what it must be compared with)?"),
};

export default recipe;
