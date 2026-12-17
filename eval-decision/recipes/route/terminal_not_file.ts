/**
 * TIPO: texto (criterios de una opción), sobre el texto actual de ROOT (no el capturado).
 * terminal calcula solo lo que no está ya en un archivo de la tarea.
 */
import { failedMark, withCriteria } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "route",
  name: "terminal_not_file",
  about: "terminal calcula solo lo que no está ya en un archivo de la tarea.",
  questions: (c) => withCriteria(c, "route", { terminal: `A command, script or program to run, or data to compute by running one (count, group, compare, parse) when it is not already in a file; or the PC and its state: hardware, OS, disks, services, processes, ports, network, time, settings, power, clipboard; or opening an app, URL or path on screen.${failedMark(c, "terminal", "route")}` }),
};

export default recipe;
