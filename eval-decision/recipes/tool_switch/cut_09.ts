/**
 * TIPO: umbral.
 * R2 con el corte en 0,9: la elegida tiene que estar muy segura para quedarse. Muestra el límite de tocar solo el umbral cuando la señal no separa los casos.
 */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = { ...prodRecipe("tool_switch"), name: "cut_09", about: "Corte de keep en 0,9.", zones: { keep: { accept: 0.9, reject: 0.9 } } };

export default recipe;
