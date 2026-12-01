/**
 * JARVIS Core — Helpers de texto que comparten los prompts del modelo generativo y los del modelo de decisión.
 */

import { MAX_TOOL_DESC_CHARS } from "../../types/limits.ts";
import { clip } from "../../utils.ts";

/** Neutraliza los delimitadores <obs> en cualquier texto interpolado. */
export const safe = (s: string): string => s.replace(/<\/?obs>/gi, "[obs]");

export const shortDesc = (d: string | undefined, fallback: string): string => (!d ? fallback : clip(d.trim(), MAX_TOOL_DESC_CHARS));
