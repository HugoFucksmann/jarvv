/**
 * TIPO: umbral.
 * D0 con el corte de `multi` en 0,6 en vez de 0,5: mismas respuestas, solo cambia la zona (no vuelve a consultar al modelo).
 */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = { ...prodRecipe("first_query"), name: "cut_multi_06", about: "Corte de multi en 0,6.", zones: { multi: { accept: 0.6, reject: 0.6 } } };

export default recipe;
