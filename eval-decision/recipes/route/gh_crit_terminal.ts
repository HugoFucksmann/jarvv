/** D1: aclara cuándo elegir `terminal` (info del sistema: RAM, CPU, disco, SO). */
import { withCriteria } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "route",
  name: "gh_crit_terminal",
  about: "Criterio de terminal: consultas de sistema (RAM, CPU, disco, SO) y comandos.",
  questions: (c) =>
    withCriteria(c, "route", {
      terminal: "System information (RAM, CPU, disk space, OS version, uptime) or running shell commands.",
    }),
};

export default recipe;
