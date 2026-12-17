/**
 * TIPO: texto (instrucción).
 * message_route con la pregunta atada a la tarea en curso: primero si el mensaje habla de ella.
 */
import { withInstructions } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "message_route",
  name: "instr_task",
  about: "Instrucción: ¿el mensaje habla de la tarea en curso (corregirla o saber cómo va) o de otra cosa?",
  questions: (c) => withInstructions(c, "route", "Is the new user message about the task in progress (to change it or to know how it goes) or about something else (small talk or another request)?"),
};

export default recipe;
