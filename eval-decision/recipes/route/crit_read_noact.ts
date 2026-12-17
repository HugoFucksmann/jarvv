/**
 * TIPO: texto (criterios de una opción), sobre el texto actual de ROOT (no el capturado).
 * files_read para calcular con datos de un archivo, y nunca para crear, cambiar o guardar archivos.
 */
import { failedMark, withCriteria } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "route",
  name: "crit_read_noact",
  about: "files_read para calcular con datos de un archivo, y nunca para crear, cambiar o guardar archivos.",
  questions: (c) => withCriteria(c, "route", { files_read: `Files or folders on disk, only to find, list, search inside or read them; or what JARVIS did in earlier tasks. Also to sum, count or compare data already in a file. Never to create, change or save files.${failedMark(c, "files_read", "route")}` }),
};

export default recipe;
