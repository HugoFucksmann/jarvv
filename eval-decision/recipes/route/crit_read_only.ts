/**
 * TIPO: texto (criterios de una opción), sobre el texto actual de ROOT (no el capturado).
 * files_read también para sumar o contar lo que el paso solo lee de un archivo, sin guardar nada.
 */
import { failedMark, withCriteria } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "route",
  name: "crit_read_only",
  about: "files_read también para sumar o contar lo que el paso solo lee de un archivo, sin guardar nada.",
  questions: (c) => withCriteria(c, "route", { files_read: `Files or folders on disk, only to find, list, search inside or read them; or what JARVIS did in earlier tasks. Also to sum or count values that this step only reads from a file, without saving anything.${failedMark(c, "files_read", "route")}` }),
};

export default recipe;
