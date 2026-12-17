/**
 * TIPO: umbral.
 * Dependencias con el corte en 0,7: un ítem cae con el fallido solo si la dependencia es clara.
 */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = { ...prodRecipe("dependency"), name: "cut_07", about: "dependent desde 0,7.", zones: { needs: { accept: 0.7, reject: 0.7 } } };

export default recipe;
