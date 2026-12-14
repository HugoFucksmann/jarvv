import type React from "react";
import type { JarvisConfig } from "../../../types/api.ts";
import {
  CollapsibleGroup,
  GroupHeading,
  NumberField,
  ReadOnlyField,
  SectionHeader,
  ToggleRow,
} from "../components/FieldPrimitives.tsx";

interface ExecutionSectionProps {
  config: JarvisConfig;
  onUpdate: (patch: Partial<JarvisConfig>) => void;
  onValidityChange: (id: string, isValid: boolean) => void;
  forceOpenFreeSearch?: boolean;
}

const formatArgs = (args?: string[]): string =>
  (args ?? []).map((arg) => (arg === "" || /\s/.test(arg) ? `"${arg}"` : arg)).join(" ");

export const ExecutionSection: React.FC<ExecutionSectionProps> = ({
  config,
  onUpdate,
  onValidityChange,
  forceOpenFreeSearch = false,
}) => (
  <div className="flex flex-col gap-5">
    <SectionHeader
      title="Ejecución, herramientas y proveedores"
      description="Controla plazos de espera de herramientas, búsqueda web, opciones de revisión y comando del servidor MCP externo."
    />

    {/* Plazos de herramientas y terminal */}
    <div className="flex flex-col gap-3">
      <GroupHeading title="Timeouts y espera de terminal" subtitle="Se aplican en vivo por llamada" />
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <NumberField
          id="cfg-provider-timeout"
          label="Proveedores (stdio)"
          unit="ms"
          value={config.providerTimeoutMs}
          onChange={(providerTimeoutMs) => onUpdate({ providerTimeoutMs })}
          onValidityChange={onValidityChange}
        />
        <NumberField
          id="cfg-web-judge-timeout"
          label="Juez búsqueda web"
          unit="ms"
          value={config.webJudgeTimeoutMs ?? 15000}
          onChange={(webJudgeTimeoutMs) => onUpdate({ webJudgeTimeoutMs })}
          onValidityChange={onValidityChange}
        />
        <NumberField
          id="cfg-runcmd-default"
          label="run_command base"
          unit="seg"
          value={config.runCommandDefaultWaitSec ?? 5}
          onChange={(runCommandDefaultWaitSec) => onUpdate({ runCommandDefaultWaitSec })}
          onValidityChange={onValidityChange}
        />
        <NumberField
          id="cfg-runcmd-max"
          label="run_command tope"
          unit="seg"
          value={config.runCommandMaxWaitSec ?? 60}
          onChange={(runCommandMaxWaitSec) => onUpdate({ runCommandMaxWaitSec })}
          onValidityChange={onValidityChange}
        />
      </div>
    </div>

    {/* Búsqueda web y revisión */}
    <div className="flex flex-col gap-2.5 pt-2 border-t border-slate-800/80">
      <GroupHeading title="Búsqueda web y guardias del flujo" />
      <ToggleRow
        id="cfg-web-judge"
        title="Juez de fragmentos en búsqueda web"
        codeKey="webSearchUseJudge"
        checked={Boolean(config.webSearchUseJudge ?? true)}
        onChange={(webSearchUseJudge) => onUpdate({ webSearchUseJudge })}
        statusText={{ on: "Activo", off: "Solo BM25" }}
        description="Puntúa los fragmentos devueltos por web_search usando el modelo de decisión (2B). Apagado usa únicamente orden léxico (BM25)."
      />
    </div>

    {/* Delegación a Claude Code */}
    <div className="flex flex-col gap-2.5 pt-2 border-t border-slate-800/80">
      <GroupHeading title="Delegación a Claude Code" />
      <ToggleRow
        id="cfg-claude-code"
        title="Delegar a Claude Code"
        codeKey="claudeCodeEnabled"
        checked={Boolean(config.claudeCodeEnabled ?? false)}
        onChange={(claudeCodeEnabled) => onUpdate({ claudeCodeEnabled })}
        statusText={{ on: "Activo", off: "Apagado" }}
        description="Cambios en proyectos de código e investigaciones largas se encargan al comando claude. Cada encargo se confirma viendo carpeta, permiso, red y minutos. Permiso, carpeta y modelo se editan en jarvis-config.json."
      />
      <ToggleRow
        id="cfg-claude-code-net"
        title="Claude Code con red"
        codeKey="claudeCodeNetwork"
        checked={Boolean(config.claudeCodeNetwork ?? false)}
        onChange={(claudeCodeNetwork) => onUpdate({ claudeCodeNetwork })}
        statusText={{ on: "Con red", off: "Sin red" }}
        description="Permite WebFetch y WebSearch dentro del encargo."
      />
      <NumberField
        id="cfg-claude-code-min"
        label="Tope por encargo"
        unit="min"
        value={config.claudeCodeMaxMinutes ?? 20}
        onChange={(claudeCodeMaxMinutes) => onUpdate({ claudeCodeMaxMinutes })}
        onValidityChange={onValidityChange}
      />
    </div>

    {/* Servidores MCP locales (solo lectura) */}
    <CollapsibleGroup
      title="Comandos de arranque MCP (solo lectura)"
      subtitle="Free Search"
      forceOpen={forceOpenFreeSearch}
    >
      <p className="text-[11px] text-slate-400 leading-relaxed">
        El comando y los argumentos de arranque son de solo lectura por seguridad. Para modificarlos, edite <code className="font-mono text-slate-200">jarvis-config.json</code> y reinicie el backend.
      </p>
      <div className="grid grid-cols-1 gap-3">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <ReadOnlyField
            id="cfg-search-cmd"
            label="Free Search (cmd)"
            value={config.freeSearchMcp?.command || ""}
            placeholder="uvx"
          />
          <div className="sm:col-span-2">
            <ReadOnlyField
              id="cfg-search-args"
              label="Argumentos"
              value={formatArgs(config.freeSearchMcp?.args)}
              placeholder="--from free-search-mcp==0.18.0 free-search-mcp"
            />
          </div>
        </div>
      </div>
    </CollapsibleGroup>
  </div>
);
