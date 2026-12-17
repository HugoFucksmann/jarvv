/**
 * TIPO: texto (criterios de dos opciones), sobre el texto actual de ROOT.
 * `crit_read_noact` (files_read calcula con datos de un archivo y nunca crea ni guarda) junto con `terminal_not_file` (terminal calcula lo que no está ya en un archivo).
 */
import { failedMark, withCriteria } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const READ = "Files or folders on disk, only to find, list, search inside or read them; or what JARVIS did in earlier tasks. Also to sum, count or compare data already in a file. Never to create, change or save files.";
const TERMINAL = "A command, script or program to run, or data to compute by running one (count, group, compare, parse) when it is not already in a file; or the PC and its state: hardware, OS, disks, services, processes, ports, network, time, settings, power, clipboard; or opening an app, URL or path on screen.";

const recipe: Recipe = {
  point: "route",
  name: "read_noact_term",
  about: "crit_read_noact + terminal_not_file.",
  questions: (c) =>
    withCriteria(c, "route", {
      files_read: `${READ}${failedMark(c, "files_read", "route")}`,
      terminal: `${TERMINAL}${failedMark(c, "terminal", "route")}`,
    }),
};

export default recipe;
