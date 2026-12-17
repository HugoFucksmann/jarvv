/**
 * TIPO: texto (criterios de una opción).
 * D1 con el criterio de `files_read` ampliado: los cálculos sobre datos que ya están en un archivo son de lectura (los casos que hoy van a la terminal).
 */
import { failedMark, withCriteria } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "route",
  name: "crit_read",
  about: "files_read también para calcular con datos de un archivo.",
  questions: (c) => {
    const q = c.captured.route;
    const base = q?.type === "choice" ? (q.criteria.files_read ?? "") : "";
    const mark = failedMark(c, "files_read", "route");
    const text = mark ? base.slice(0, -mark.length) : base;
    return withCriteria(c, "route", { files_read: `${text} Also to sum, count or compare data that is already written in a file.` });
  },
};

export default recipe;
