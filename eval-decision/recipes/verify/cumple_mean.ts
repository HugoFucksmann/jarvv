/**
 * TIPO: más preguntas (promedio de dos redacciones).
 * D4 con una segunda redacción de `cumple`; la señal es el promedio. `ok` queda como en prod (y vale 1 si ROOT ya lo había respondido por código).
 */
import { combine, noul, noulQ } from "../../recipe.ts";
import type { Questions, Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "verify",
  name: "cumple_mean",
  about: "cumple = promedio de dos redacciones.",
  questions: (c) => ({
    ...(structuredClone(c.captured) as Questions),
    cumple2: noulQ("Did this call achieve the goal of the step, not only run without errors?"),
  }),
  combine: (a, c) => ({ ok: "ok" in c.captured ? noul(a, "ok") : 1, cumple: combine.mean([noul(a, "cumple"), noul(a, "cumple2")]) }),
};

export default recipe;
