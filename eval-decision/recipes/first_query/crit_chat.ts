/**
 * TIPO: texto (criterios de una opción).
 * D0 con otro texto para `chat`: deja claro que una pregunta que necesita un dato de afuera (la hora, el clima) no es charla. Mismas preguntas y claves que prod.
 */
import { withCriteria } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "first_query",
  name: "crit_chat",
  about: "Criterio de chat: solo saludo o charla que se contesta sin buscar nada.",
  questions: (c) => withCriteria(c, "kind", { chat: "Greeting, thanks, a joke or small talk that can be answered without looking anything up (no current data such as time, weather or files)." }),
};

export default recipe;
