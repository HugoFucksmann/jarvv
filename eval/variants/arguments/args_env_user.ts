/**
 * eval/variants/arguments/args_env_user.ts
 *
 * Arguments — solo el nombre de usuario de Windows en `ENV` (`user=<usuario>`), sin las carpetas: el modelo deduce el resto de cómo funciona Windows. Es lo que se probó y se descartó
 * (traza 1nlz: armó `/Users/hugof/Desktop` y `~/Escritorio`); queda como referencia para medir contra las cuatro rutas de producción.
 */

import { PROMPTS } from "../../../src/core/models/prompts.ts";
import type { ArgsViewPromptData } from "../../../src/core/models/prompts.ts";
import type { Platform } from "../../../src/core/environment.ts";
import type { ProviderTool as MCPTool } from "../../../src/core/types/provider.ts";
import type { Variant } from "../../core/variants/types.ts";

const BASE = PROMPTS.ARGUMENTS_VIEW;
const PATH_RULE = "For file paths, use the real paths provided in ENV. Never use placeholders or environment variables.";
const ENV_BLOCK = /ENV:\n<obs>\n([\s\S]*?)\n<\/obs>/;

/** El bloque `ENV` de la vista con solo el usuario (el último nombre de `home`). */
function userOnly(view: string): string {
  const block = ENV_BLOCK.exec(view);
  if (block === null) return view;
  const home = /^home=(.*)$/m.exec(block[1])?.[1] ?? "";
  const user = home.replace(/\\/g, "/").split("/").filter(Boolean).pop();
  return user === undefined ? view.replace(ENV_BLOCK, "") : view.replace(ENV_BLOCK, `ENV:\n<obs>\nuser=${user}\n</obs>`);
}

const ARGUMENTS_VIEW = {
  ...BASE,
  buildSystemPrompt(tool: MCPTool, platform: Platform): string {
    const text = BASE.buildSystemPrompt(tool, platform);
    if (!text.includes(PATH_RULE)) throw new Error("args_env_user: la frase de rutas de producción cambió.");
    return text.replace(PATH_RULE, "For file paths in the user's folders, use the Windows user name in ENV. Never use placeholders or environment variables.");
  },
  buildUserPrompt(data: ArgsViewPromptData): string {
    return BASE.buildUserPrompt({ ...data, view: userOnly(data.view) });
  },
};

const args_env_user: Variant = {
  name: "args_env_user",
  mode: "prompt",
  prompts: { PROMPTS: { ARGUMENTS_VIEW } },
};
export default args_env_user;
