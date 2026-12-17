/**
 * TIPO: texto (criterios de una sí/no).
 * Dependencias con otros criterios: B depende de A también si sin A no tiene sentido (no solo si usa su resultado).
 */
import type { Questions, Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "dependency",
  name: "crit_pointless",
  about: "Criterios: depende si sin A falla o no tiene sentido.",
  questions: (c) => {
    const q = structuredClone(c.captured) as Questions;
    q.needs = { ...q.needs, type: "noul", criteria: { true: "Without A, B fails or makes no sense.", false: "B is useful on its own even if A failed." } };
    return q;
  },
};

export default recipe;
