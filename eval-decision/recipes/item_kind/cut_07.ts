/**
 * TIPO: umbral.
 * Tipo de ítem con el corte de `gather` en 0,7: un ítem tiene que parecer búsqueda con más seguridad para ser `gather`.
 */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = { ...prodRecipe("item_kind"), name: "cut_07", about: "gather desde 0,7.", zones: { kind: { accept: 0.7, reject: 0.7 } } };

export default recipe;
