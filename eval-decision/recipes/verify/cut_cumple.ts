/**
 * TIPO: umbral.
 * D4 con la zona de `cumple` en 0,3–0,5 (prod 0,2–0,6): menos casos en la duda.
 */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = { ...prodRecipe("verify"), name: "cut_cumple", about: "cumple 0,3–0,5.", zones: { cumple: { accept: 0.5, reject: 0.3 } } };

export default recipe;
