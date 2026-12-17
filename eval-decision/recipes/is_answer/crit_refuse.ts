/**
 * TIPO: texto (agregar criterios).
 * is_answer con criterios para el sí y el no (prod no tiene): negarse, cancelar o elegir una opción también responde.
 */
import type { Questions, Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "is_answer",
  name: "crit_refuse",
  about: "Criterios: elegir, aceptar, negarse o cancelar es responder.",
  questions: (c) => {
    const q = structuredClone(c.captured) as Questions;
    q.answers = {
      ...q.answers,
      type: "noul",
      criteria: {
        true: "It gives what was asked, picks an option, accepts, refuses, cancels or says how to go on.",
        false: "It asks for something else, or is a comment or thanks that does not choose anything.",
      },
    };
    return q;
  },
};

export default recipe;
