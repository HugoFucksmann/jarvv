/**
 * eval/variants/arguments/args_env_none.ts
 *
 * Arguments — sin `ENV`: el modelo no recibe ninguna carpeta del usuario. Referencia para medir contra las cuatro rutas de producción.
 */

import { PROMPTS } from "../../../src/core/models/prompts.ts";
import type { ArgsViewPromptData } from "../../../src/core/models/prompts.ts";
import type { Platform } from "../../../src/core/environment.ts";
import type { ProviderTool as MCPTool } from "../../../src/core/types/provider.ts";
import type { Variant } from "../../core/variants/types.ts";

const BASE = PROMPTS.ARGUMENTS_VIEW;
const PATH_RULE = "For file paths, use the real paths provided in ENV. Never use placeholders or environment variables.";
const ENV_BLOCK = /ENV:\n<obs>\n[\s\S]*?\n<\/obs>\n*/;

const ARGUMENTS_VIEW = {
  ...BASE,
  buildSystemPrompt(tool: MCPTool, platform: Platform): string {
    const text = BASE.buildSystemPrompt(tool, platform);
    if (!text.includes(PATH_RULE)) throw new Error("args_env_none: la frase de rutas de producción cambió.");
    return text.replace(PATH_RULE, "Never use placeholders or environment variables in file paths.");
  },
  buildUserPrompt(data: ArgsViewPromptData): string {
    return BASE.buildUserPrompt({ ...data, view: data.view.replace(ENV_BLOCK, "") });
  },
};

const args_env_none: Variant = {
  name: "args_env_none",
  mode: "prompt",
  prompts: { PROMPTS: { ARGUMENTS_VIEW } },
};
export default args_env_none;
