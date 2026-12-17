/**
 * TIPO: tipo de pregunta (opciones → sí/no invertida).
 * Tipo de ítem con una sola sí/no: «¿esta parte cambia algo en la PC?». `kind` (gather) = 1 − esa. Conserva el ítem con `dataOf`.
 */
import { dataOf, noul, noulQ } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "item_kind",
  name: "noul_act",
  about: "gather = 1 − ¿cambia algo en la PC?",
  questions: (c) => ({ acts: noulQ(`${dataOf(c, "kind")}\nDoes this part change something on the computer (create, write or add to a file, move, open, play or run something)?`) }),
  combine: (a) => ({ kind: 1 - noul(a, "acts") }),
};

export default recipe;
