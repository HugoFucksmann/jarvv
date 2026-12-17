/**
 * TIPO: umbral.
 * Lecturas con el corte en 0,3 (prod 0,5): entran más lecturas. El costo de dejar afuera una que hacía falta es alto.
 */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = { ...prodRecipe("read_relevance"), name: "cut_03", about: "relevant desde 0,3.", zones: { relevant: { accept: 0.3, reject: 0.3 } } };

export default recipe;
