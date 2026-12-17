/**
 * TIPO: más preguntas (promedio).
 * D0 con una segunda pregunta sí/no sobre la cantidad de acciones; `multi` es el promedio de las dos. `chat` sigue saliendo de la pregunta de opciones.
 */
import { combine, noul, noulQ, probs } from "../../recipe.ts";
import type { Questions, Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "first_query",
  name: "multi_two",
  about: "multi = promedio de la pregunta de prod y una segunda redacción.",
  questions: (c) => ({
    ...(structuredClone(c.captured) as Questions),
    two_actions: noulQ("Count the actions the request asks for (find, read, write, open, play, run...). Are there two or more?"),
  }),
  combine: (a) => ({ chat: probs(a, "kind").chat ?? 0, multi: combine.mean([noul(a, "multi"), noul(a, "two_actions")]) }),
};

export default recipe;
