/**
 * TIPO: texto (criterios).
 * message_route: «también…» o «excluí…» sobre lo mismo que hace la tarea es corrección; un pedido nuevo es algo que la tarea no toca.
 */
import { withCriteria } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "message_route",
  name: "crit_also",
  about: "Criterios: ampliar o recortar lo mismo que hace la tarea es corrección; pedido nuevo es otro tema.",
  questions: (c) =>
    withCriteria(c, "route", {
      correction: 'It changes, adds to or limits what the task in progress does, on the same subject: "also", "instead", "better", "not", "exclude", another place, format or date.',
      new_request: "It asks for something on another subject that the task in progress does not touch: to do it, look it up or remember it, now or later.",
    }),
};

export default recipe;
