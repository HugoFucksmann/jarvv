/**
 * TIPO: texto (criterios de una opción), sobre el texto actual de ROOT (no el capturado).
 * El texto de `crit_read` tal como lo vería ROOT: el criterio de hoy de `files_read` más «Also to sum, count or compare data that is already written in a file.».
 */
import { failedMark, withCriteria } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const TEXT = "Files or folders on disk, only to find, list, search inside or read them; or what JARVIS did in earlier tasks. Also to sum, count or compare data that is already written in a file.";

const recipe: Recipe = {
  point: "route",
  name: "crit_read_now",
  about: "crit_read sobre el texto actual de ROOT.",
  questions: (c) => withCriteria(c, "route", { files_read: `${TEXT}${failedMark(c, "files_read", "route")}` }),
};

export default recipe;
