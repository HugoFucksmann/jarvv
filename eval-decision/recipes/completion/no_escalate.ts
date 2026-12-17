/**
 * TIPO: umbral (qué hacer en la duda).
 * D5 sin escalar: en la zona de duda decide «incompleta» (`inBand: reject`) en vez de consultar de nuevo. Mismas respuestas; muestra cómo cambiar la acción de la duda.
 */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = { ...prodRecipe("completion"), name: "no_escalate", about: "En la duda, incompleta.", zones: { request_complete: { inBand: "reject" } } };

export default recipe;
