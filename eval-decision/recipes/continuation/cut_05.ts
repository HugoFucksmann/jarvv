/** Seguimiento con el corte en 0,5 en vez de 0,3: mismas preguntas que prod, solo cambia la zona (ejemplo de receta de umbral; no llama al modelo de nuevo). */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = { ...prodRecipe("continuation"), name: "cut_05", about: "Corte 0,5.", zones: { follow: { accept: 0.5, reject: 0.5 } } };

export default recipe;
