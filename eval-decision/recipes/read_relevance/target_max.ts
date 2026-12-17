/**
 * TIPO: más preguntas (máximo).
 * Lecturas con una segunda pregunta: ¿es el archivo que la tarea escribe o revisa? Entra si cualquiera de las dos dice que sí.
 */
import { combine, dataOf, noul, noulQ } from "../../recipe.ts";
import type { Questions, Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "read_relevance",
  name: "target_max",
  about: "relevant = máximo con ¿es el archivo que la tarea toca?",
  questions: (c) => ({
    ...(structuredClone(c.captured) as Questions),
    target: noulQ(`${dataOf(c, "relevant")}\nIs this READ the file that the TASK writes to or checks?`),
  }),
  combine: (a) => ({ relevant: combine.max([noul(a, "relevant"), noul(a, "target")]) }),
};

export default recipe;
