/**
 * TIPO: umbral (zona de duda).
 * is_answer con la zona de duda más chica (0,4–0,6 en vez de 0,3–0,7): menos preguntas con botones, a cambio de más decisiones.
 */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = { ...prodRecipe("is_answer"), name: "band_narrow", about: "Duda solo entre 0,4 y 0,6.", zones: { answers: { accept: 0.6, reject: 0.4 } } };

export default recipe;
