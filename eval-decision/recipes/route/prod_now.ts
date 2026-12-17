/**
 * TIPO: referencia. El criterio de `files_read` de hoy en ROOT, fijo: para comparar en casos capturados con otra versión del texto (p. ej. durante una prueba de variante en vivo).
 */
import { failedMark, withCriteria } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const READ = "Files or folders on disk, only to find, list, search inside or read them; or what JARVIS did in earlier tasks.";

const recipe: Recipe = {
  point: "route",
  name: "prod_now",
  about: "prod con el texto actual de files_read, fijo.",
  questions: (c) => withCriteria(c, "route", { files_read: `${READ}${failedMark(c, "files_read", "route")}` }),
};

export default recipe;
