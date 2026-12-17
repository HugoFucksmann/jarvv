/**
 * TIPO: más preguntas (máximo).
 * Seguimiento con una pregunta extra sobre referencias; alcanza con que una de las dos diga que sí (máximo). Sube los «sigue», a costa de más falsos «sigue».
 */
import { combine, noul, noulQ } from "../../recipe.ts";
import type { Questions, Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "continuation",
  name: "ref_max",
  about: "follow = máximo entre la pregunta de prod y una sobre referencias.",
  questions: (c) => ({
    ...(structuredClone(c.captured) as Questions),
    ref: noulQ("Does the new request mention a file, place or result that only the previous task explains (for example \"the notes file\" right after creating notes.txt)?"),
  }),
  combine: (a) => ({ follow: combine.max([noul(a, "follow"), noul(a, "ref")]) }),
};

export default recipe;
