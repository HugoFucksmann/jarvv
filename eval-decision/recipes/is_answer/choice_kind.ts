/**
 * TIPO: tipo de pregunta (sí/no → opciones).
 * is_answer con una pregunta de tres opciones (respuesta, pedido nuevo, comentario); la señal es la probabilidad de «respuesta».
 */
import { probs } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "is_answer",
  name: "choice_kind",
  about: "answers = P(respuesta) entre respuesta, pedido nuevo y comentario.",
  questions: () => ({
    kind: {
      type: "choice",
      instructions: "What is the user message, given the question?",
      criteria: {
        answer: "An answer to the question: it gives what was asked, picks, accepts, refuses or says how to go on.",
        new_request: "A different request: to do or find something else.",
        comment: "A comment, greeting or thanks that does not answer.",
      },
    },
  }),
  combine: (a) => ({ answers: probs(a, "kind").answer ?? 0 }),
};

export default recipe;
