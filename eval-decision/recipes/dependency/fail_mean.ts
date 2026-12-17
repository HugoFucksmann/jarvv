/**
 * TIPO: más preguntas (promedio).
 * Dependencias con una segunda redacción («¿B fallaría si A nunca se hizo?»), conservando el par de ítems; la señal es el promedio.
 */
import { combine, dataOf, noul, noulQ } from "../../recipe.ts";
import type { Questions, Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "dependency",
  name: "fail_mean",
  about: "needs = promedio con ¿B fallaría sin A?",
  questions: (c) => ({
    ...(structuredClone(c.captured) as Questions),
    fails: noulQ(`${dataOf(c, "needs")}\nWould ITEM B fail if ITEM A was never done?`),
  }),
  combine: (a) => ({ needs: combine.mean([noul(a, "needs"), noul(a, "fails")]) }),
};

export default recipe;
