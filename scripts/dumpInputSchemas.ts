import fs from 'node:fs';
import path from 'node:path';
import { ConfigManager } from "../src/core/config/manager.ts";
import { FreeSearchMCPServer } from '../src/core/mcp/freeSearchMcp.ts';
import { ProviderRegistry } from '../src/core/tools/registry.ts';
import type { ProviderTool } from "../src/core/types/provider.ts";

async function generateMarkdown() {
  console.log('[Script] Inicializando servidores MCP y ProviderRegistry...');
  const fsServer = new FreeSearchMCPServer(() => ConfigManager.getConfig());
  const discovery = new ProviderRegistry([fsServer]);

  try {
    console.log('[Script] Descubriendo tools de free_search...');
    const discovered = await discovery.discoverAll(true);

    const fsTools = discovered['free_search'] || [];

    console.log(`[Script] Obtenidas ${fsTools.length} tools de free_search.`);

    const formatServerTools = (serverName: string, tools: ProviderTool[]): string => {
      let section = `# MCP Server: ${serverName}\n\n`;
      section += `Total de herramientas: ${tools.length}\n\n`;

      for (const tool of tools) {
        section += `## Tool: \`${tool.name}\`\n\n`;
        if (tool.description) {
          section += `### Descripción\n\`\`\`\n${tool.description.trim()}\n\`\`\`\n\n`;
        }
        section += `### inputSchema\n\`\`\`json\n${JSON.stringify(tool.inputSchema, null, 2)}\n\`\`\`\n\n`;
        section += `---\n\n`;
      }
      return section;
    };

    let mdContent = `# Input Schemas — Herramientas MCP de Jarvis\n\n`;
    mdContent += `Documento generado automáticamente con los esquemas de entrada (\`inputSchema\`) de las herramientas provistas por los servidores MCP configurados en Jarvis: **free_search**.\n\n`;
    mdContent += `---\n\n`;

    mdContent += formatServerTools('free_search', fsTools);

    const outPath = path.resolve('inputSchemaMCP.md');
    fs.writeFileSync(outPath, mdContent.trimEnd() + '\n', 'utf8');
    console.log(`[Script] Guardado exitosamente en: ${outPath}`);
  } catch (error) {
    console.error('[Script] Error generando inputSchemaMCP.md:', error);
    process.exitCode = 1;
  } finally {
    console.log('[Script] Cerrando conexiones de transporte MCP...');
    await Promise.allSettled([fsServer.close()]);
    console.log('[Script] Finalizado.');
    process.exit(process.exitCode || 0);
  }
}

generateMarkdown();
