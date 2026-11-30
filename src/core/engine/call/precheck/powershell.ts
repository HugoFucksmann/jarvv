/**
 * JARVIS Core — Analizador de comandos de PowerShell: lanza un proceso que parsea el comando (sin ejecutarlo) y lo resuelve con `Get-Command`.
 * Solo corre en Windows; si falla o expira devuelve `null` y el pre-chequeo no rechaza por eso.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { FIXED_TIMEOUTS } from "../../../timeouts.ts";
import type { CommandAnalyzer, CommandReport } from "./types.ts";

const execFileAsync = promisify(execFile);

/**
 * `powershell -Command "..."` (o `pwsh`, `-c`, con opciones como `-NoProfile` antes): el texto entre comillas lo analiza otro PowerShell,
 * así que el analizador solo ve el comando externo y no encontraría errores de sintaxis del interior. Devuelve ese texto interior, o null
 * si el comando no tiene esa forma.
 */
export function unwrapPowerShellCommand(command: string): string | null {
  const m = /^\s*(?:powershell|pwsh)(?:\.exe)?((?:\s+-(?!c(?:ommand)?\b)[A-Za-z]+(?:\s+(?!-)\S+)?)*)\s+-c(?:ommand)?\s+([\s\S]+)$/i.exec(command);
  if (m === null) return null;
  let inner = m[2].trim();
  const quote = inner[0];
  if ((quote === '"' || quote === "'") && inner.length >= 2 && inner.endsWith(quote)) {
    inner = inner.slice(1, -1);
    if (quote === '"') inner = inner.replace(/\\"/g, '"');
  }
  return inner.trim() === "" ? null : inner;
}

const ANALYZER_TIMEOUT_MS = FIXED_TIMEOUTS.analyzerMs;

/**
 * Un solo proceso PowerShell: parsea el comando (parser oficial, sin ejecutarlo), lista cada comando que invoca y lo resuelve
 * con `Get-Command`. El comando viaja por una variable de entorno: sin escapes de comillas.
 */
const ANALYZER_SCRIPT = [
  "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)",
  "$tok = $null; $err = $null",
  "$ast = [System.Management.Automation.Language.Parser]::ParseInput($env:JARVIS_COMMAND, [ref]$tok, [ref]$err)",
  "$cmds = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] }, $true)",
  "$list = @()",
  "$paths = New-Object System.Collections.Generic.List[string]",
  "$unres = New-Object System.Collections.Generic.List[string]",
  "$pathPattern = '^([A-Za-z]:([\\\\/]|$)|\\\\\\\\|//[^/]+/[^/]+|~([\\\\/]|$)|\\.\\.?([\\\\/]|$)|.*/\\.\\.(?:[\\\\/]|$)|/[^/\\s]+/[^/\\s]+)'",
  "$dynPattern = '^(\\$env:|~|\\$[A-Za-z_{]|[A-Za-z]:|\\\\\\\\|\\.\\.?[\\\\/]|.*[/\\\\])'",
  "$autoSafeVars = @('true','false','null','_','psitem','args','host','error','myinvocation','lastexitcode','?')",
  "foreach ($c in $cmds) {",
  "  $name = $c.GetCommandName(); if (-not $name) { continue }",
  "  $info = Get-Command -Name $name -ErrorAction SilentlyContinue | Select-Object -First 1",
  "  $kind = if ($info) { [string]$info.CommandType } else { 'None' }",
  "  $dash = @($c.CommandElements | Where-Object { $_.Extent.Text -like '--?*' } | ForEach-Object { $_.Extent.Text })",
  "  $list += [pscustomobject]@{ name = $name; kind = $kind; dashOptions = $dash }",
  "  for ($i = 0; $i -lt $c.CommandElements.Count; $i++) {",
  "    $el = $c.CommandElements[$i]",
  "    if ($i -eq 0 -and $el.Extent.Text -notmatch $pathPattern) { continue }",
  "    if ($el -is [System.Management.Automation.Language.CommandParameterAst]) { $el = $el.Argument; if (-not $el) { continue } }",
  "    if ($el -is [System.Management.Automation.Language.VariableExpressionAst]) {",
  "      $vname = $el.VariablePath.UserPath.ToLowerInvariant()",
  "      if ($autoSafeVars -notcontains $vname) { $unres.Add($el.Extent.Text) }",
  "    } elseif ($el -is [System.Management.Automation.Language.SubExpressionAst] -or $el -is [System.Management.Automation.Language.ParenExpressionAst] -or $el -is [System.Management.Automation.Language.InvokeMemberExpressionAst] -or $el -is [System.Management.Automation.Language.MemberExpressionAst]) {",
  "      $unres.Add($el.Extent.Text)",
  "    }",
  "  }",
  "}",
  "foreach ($s in $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.StringConstantExpressionAst] }, $true)) {",
  "  $v = $s.Value",
  "  if ($v -and ($v -notmatch '^[A-Za-z]{2,}:') -and (($v -match $pathPattern) -or ($v -notmatch '^-' -and $v -match '^[^\\s*?]+\\\\[^\\s*?]+'))) {",
  "    $paths.Add($v)",
  "  }",
  "}",
  "foreach ($e in $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.ExpandableStringExpressionAst] }, $true)) {",
  "  if ($e.NestedExpressions.Count -gt 0 -and $e.Value -notmatch '^[A-Za-z]{2,}:' -and $e.Value -match $dynPattern) {",
  "    $unres.Add($e.Extent.Text)",
  "  }",
  "}",
  "foreach ($r in $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FileRedirectionAst] }, $true)) {",
  "  $loc = $r.Location",
  "  if ($loc -is [System.Management.Automation.Language.StringConstantExpressionAst]) {",
  "    $lv = $loc.Value",
  "    if ($lv -and $lv -notmatch '^(?:nul|/dev/null)$') { $paths.Add($lv) }",
  "  } elseif ($loc -and $loc.Extent.Text -ne '$null') {",
  "    $unres.Add($loc.Extent.Text)",
  "  }",
  "}",
  "[pscustomobject]@{ syntaxErrors = @($err | ForEach-Object { $_.Message }); commands = $list; detectedPaths = @($paths | Select-Object -Unique); unresolvablePaths = @($unres | Select-Object -Unique) } | ConvertTo-Json -Compress -Depth 4",
].join("\n");

/**
 * El JSON que imprime `ANALYZER_SCRIPT` convertido en `CommandReport`. ConvertTo-Json colapsa los arreglos de un elemento a un valor suelto y deja un arreglo vacío como
 * nada: se normaliza todo a arreglos. Pura (se prueba sin PowerShell); lanza si `stdout` no es JSON.
 */
export function parseAnalyzerOutput(stdout: string): CommandReport {
  const parsed = JSON.parse(stdout) as { syntaxErrors?: unknown; commands?: unknown; detectedPaths?: unknown; unresolvablePaths?: unknown };
  const asArray = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : v === undefined || v === null ? [] : [v as T]);
  const detectedPaths = asArray<string>(parsed.detectedPaths).filter((s): s is string => typeof s === "string");
  const unresolvablePaths = asArray<string>(parsed.unresolvablePaths).filter((s): s is string => typeof s === "string");
  return {
    syntaxErrors: asArray<string>(parsed.syntaxErrors),
    commands: asArray<{ name: string; kind: string; dashOptions?: unknown }>(parsed.commands).map((c) => ({
      name: c.name,
      kind: c.kind,
      dashOptions: asArray<string>(c.dashOptions),
    })),
    ...(detectedPaths.length > 0 ? { detectedPaths } : {}),
    ...(unresolvablePaths.length > 0 ? { unresolvablePaths } : {}),
  };
}

export const analyzePowerShell: CommandAnalyzer = async (command) => {
  try {
    const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ANALYZER_SCRIPT], {
      timeout: ANALYZER_TIMEOUT_MS,
      windowsHide: true,
      env: { ...process.env, JARVIS_COMMAND: command },
    });
    return parseAnalyzerOutput(stdout);
  } catch {
    return null;
  }
};
