/**
 * TIPO: umbral.
 * D3 con el corte de `approved` en 0,75 (prod usa 0,65 de review_sensitive). La zona de duda sigue aprobando las escrituras reversibles.
 */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = { ...prodRecipe("review"), name: "cut_075", about: "Corte de approved en 0,75.", zones: { approved: { accept: 0.75 } } };

export default recipe;
