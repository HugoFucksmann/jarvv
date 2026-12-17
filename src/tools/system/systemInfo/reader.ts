/** Lector real del sistema (PowerShell y Node). Las pruebas lo reemplazan por un `SystemReader` falso. */

import { execFile } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";
import { errorMessage, isRecord } from "../../../core/utils.ts";
import { PS_UTF8_PREFIX } from "../../psPrefix.ts";
import { DEFAULT_SYSTEM_TIMEOUT_MS } from "./types.ts";
import type { HostOsInfo, DiskInfo, ServiceInfo, DevToolInfo, NetworkInterfaceSummary, NetworkInfo, ProcessInfo, PortInfo, DateTimeInfo, SystemReader } from "./types.ts";
import { unknownValue } from "./sections.ts";

const execFileAsync = promisify(execFile);

const PS_GPUS_SCRIPT = [
  PS_UTF8_PREFIX,
  "@(Get-CimInstance Win32_VideoController | ForEach-Object { [pscustomobject]@{ Name = $_.Name } }) | ConvertTo-Json -Compress",
].join("; ");

const PS_DISKS_SCRIPT = [
  PS_UTF8_PREFIX,
  "@(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { [pscustomobject]@{ DeviceID = $_.DeviceID; VolumeName = $_.VolumeName; FileSystem = $_.FileSystem; Size = [double]$_.Size; FreeSpace = [double]$_.FreeSpace } }) | ConvertTo-Json -Compress",
].join("; ");

const PS_SERVICES_SCRIPT = [
  PS_UTF8_PREFIX,
  "@(Get-Service | ForEach-Object { [pscustomobject]@{ Name = $_.Name; DisplayName = $_.DisplayName; Status = $_.Status.ToString() } }) | ConvertTo-Json -Compress",
].join("; ");

const PS_PROCESSES_SCRIPT = [
  PS_UTF8_PREFIX,
  "@(Get-Process | ForEach-Object { [pscustomobject]@{ Pid = $_.Id; Name = $_.ProcessName; Cpu = if ($null -ne $_.CPU) { [double]$_.CPU } else { 0.0 }; Mem = [double]$_.WorkingSet64; Title = $_.MainWindowTitle } }) | ConvertTo-Json -Compress",
].join("; ");

const PS_PORTS_SCRIPT = [
  PS_UTF8_PREFIX,
  "$names = @{}; Get-Process -ErrorAction SilentlyContinue | ForEach-Object { $names[[int]$_.Id] = $_.ProcessName }",
  "$tcp = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ForEach-Object { [pscustomobject]@{ Proto = 'tcp'; Addr = $_.LocalAddress; Port = [int]$_.LocalPort; State = $_.State.ToString(); Pid = [int]$_.OwningProcess; Proc = $names[[int]$_.OwningProcess] } })",
  "$udp = @(Get-NetUDPEndpoint -ErrorAction SilentlyContinue | ForEach-Object { [pscustomobject]@{ Proto = 'udp'; Addr = $_.LocalAddress; Port = [int]$_.LocalPort; State = 'Open'; Pid = [int]$_.OwningProcess; Proc = $names[[int]$_.OwningProcess] } })",
  "@($tcp + $udp) | ConvertTo-Json -Compress",
].join("; ");

const PS_NET_EXTRA_SCRIPT = [
  PS_UTF8_PREFIX,
  "$gw = (Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Sort-Object RouteMetric | Select-Object -First 1).NextHop",
  "$dns = @(Get-DnsClientServerAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | ForEach-Object { $_.ServerAddresses } | Select-Object -Unique)",
  "[pscustomobject]@{ Gateway = $gw; Dns = $dns } | ConvertTo-Json -Compress",
].join("; ");

async function runPowerShellJson(script: string, timeoutMs: number, signal?: AbortSignal): Promise<unknown[]> {
  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { timeout: timeoutMs, windowsHide: true, maxBuffer: 6 * 1024 * 1024, signal },
  );
  const trimmed = stdout.trim();
  if (trimmed === "" || trimmed === "null") return [];
  const parsed: unknown = JSON.parse(trimmed);
  return Array.isArray(parsed) ? parsed : [parsed];
}

function defaultReadHost(): HostOsInfo {
  const cpus = os.cpus();
  const cpuModel = cpus[0]?.model?.trim() || "unknown";
  const release = os.release();
  const osVersion = typeof os.version === "function" ? os.version() : os.type();
  const buildParts = release.split(".");
  const osBuild = buildParts.length >= 3 ? buildParts[2] : release;
  let user: HostOsInfo["user"];
  try {
    user = os.userInfo().username;
  } catch (error) {
    user = unknownValue(errorMessage(error));
  }
  return {
    cpuModel,
    cores: cpus.length,
    totalMemBytes: os.totalmem(),
    freeMemBytes: os.freemem(),
    osName: os.type() === "Windows_NT" ? "Windows" : os.type(),
    osVersion,
    osBuild,
    arch: os.arch(),
    uptimeSec: Math.floor(os.uptime()),
    user,
  };
}

function defaultReadDateTime(): DateTimeInfo {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const hours = String(now.getHours()).padStart(2, "0");
  const minutes = String(now.getMinutes()).padStart(2, "0");
  const seconds = String(now.getSeconds()).padStart(2, "0");
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "local";
  return {
    iso: now.toISOString(),
    localDateTime: `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`,
    timeZone,
    utcOffsetMinutes: -now.getTimezoneOffset(),
    unixMs: now.getTime(),
  };
}

function collectNodeNetworkInterfaces(): NetworkInterfaceSummary[] {
  const raw = os.networkInterfaces();
  const list: NetworkInterfaceSummary[] = [];
  for (const [name, addrs] of Object.entries(raw)) {
    if (!addrs || addrs.length === 0) continue;
    const ips = addrs.map((a) => a.address);
    const internal = addrs.every((a) => a.internal);
    const mac = addrs.find((a) => a.mac && a.mac !== "00:00:00:00:00:00")?.mac;
    list.push({ name, addresses: ips, internal, ...(mac ? { mac } : {}) });
  }
  return list;
}

function firstLine(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "") ?? "";
}

async function probeDevTool(tool: string, timeoutMs: number, platform: NodeJS.Platform, signal?: AbortSignal): Promise<DevToolInfo> {
  const args = tool === "java" ? ["-version"] : tool === "go" ? ["version"] : ["--version"];
  // En Windows npm/code son `.cmd`: Node no los ejecuta sin shell, así que se pasan por cmd.exe (nombre y argumentos fijos, sin entrada del usuario).
  const viaCmd = platform === "win32" &&(tool === "npm" || tool === "code");
  try {
    const { stdout, stderr } = await execFileAsync(viaCmd ? "cmd.exe" : tool, viaCmd ? ["/d", "/s", "/c", `${tool} ${args.join(" ")}`] : args, {
      timeout: Math.min(timeoutMs, 3_000),
      windowsHide: true,
      signal,
    });
    const version = firstLine(`${stdout}\n${stderr}`);
    return { name: tool, installed: true, version: version || "installed" };
  } catch (error) {
    const err = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
    if (err.code === "ENOENT") return { name: tool, installed: false };
    // Vía cmd.exe, un programa que no está en el PATH no da ENOENT sino exit 1 con "no se reconoce / is not recognized".
    if (viaCmd && /is not recognized|no se reconoce/i.test(`${err.stdout ?? ""}
${err.stderr ?? ""}`)) return { name: tool, installed: false };
    const output = firstLine(`${err.stdout ?? ""}\n${err.stderr ?? ""}`);
    if (err.code === undefined && output !== "") return { name: tool, installed: true, version: output };
    return { name: tool, installed: "unknown", reason: errorMessage(error) };
  }
}

export function createDefaultSystemReader(
  platform: NodeJS.Platform = process.platform,
  timeoutMs = DEFAULT_SYSTEM_TIMEOUT_MS,
): SystemReader {
  const requireWindows = (what: string): void => {
    if (platform !== "win32") {
      throw new Error(`${what} requires Windows PowerShell (current platform: ${platform}).`);
    }
  };

  return {
    readHost: defaultReadHost,
    readDateTime: defaultReadDateTime,
    async readGpus(signal?: AbortSignal): Promise<readonly string[]> {
      requireWindows("GPU information");
      const rows = await runPowerShellJson(PS_GPUS_SCRIPT, timeoutMs, signal);
      return rows
        .filter(isRecord)
        .map((r) => (typeof r.Name === "string" ? r.Name.trim() : ""))
        .filter((n) => n !== "");
    },
    async readDisks(signal?: AbortSignal): Promise<readonly DiskInfo[]> {
      requireWindows("Disk information");
      const rows = await runPowerShellJson(PS_DISKS_SCRIPT, timeoutMs, signal);
      const disks: DiskInfo[] = [];
      for (const r of rows) {
        if (!isRecord(r) || typeof r.DeviceID !== "string") continue;
        const sizeBytes = typeof r.Size === "number" && Number.isFinite(r.Size) ? r.Size : 0;
        const freeBytes = typeof r.FreeSpace === "number" && Number.isFinite(r.FreeSpace) ? r.FreeSpace : 0;
        const usedPercent = sizeBytes > 0 ? Math.round(((sizeBytes - freeBytes) / sizeBytes) * 1000) / 10 : 0;
        disks.push({
          letter: r.DeviceID.trim(),
          label: typeof r.VolumeName === "string" ? r.VolumeName.trim() : "",
          fileSystem: typeof r.FileSystem === "string" ? r.FileSystem.trim() : "unknown",
          sizeBytes,
          freeBytes,
          usedPercent,
        });
      }
      return disks;
    },
    async readServices(signal?: AbortSignal): Promise<readonly ServiceInfo[]> {
      requireWindows("Windows services list");
      const rows = await runPowerShellJson(PS_SERVICES_SCRIPT, timeoutMs, signal);
      const services: ServiceInfo[] = [];
      for (const r of rows) {
        if (!isRecord(r) || typeof r.Name !== "string") continue;
        services.push({
          name: r.Name.trim(),
          displayName: typeof r.DisplayName === "string" ? r.DisplayName.trim() : r.Name.trim(),
          status: typeof r.Status === "string" ? r.Status.trim() : "unknown",
        });
      }
      return services;
    },
    async readDevTools(tools: readonly string[], signal?: AbortSignal): Promise<readonly DevToolInfo[]> {
      return Promise.all(tools.map((tool) => probeDevTool(tool, timeoutMs, platform, signal)));
    },
    async readNetwork(signal?: AbortSignal): Promise<NetworkInfo> {
      const interfaces = collectNodeNetworkInterfaces();
      let defaultGateway: string | undefined;
      let dnsServers: string[] | undefined;

      if (platform === "win32") {
        try {
          const rows = await runPowerShellJson(PS_NET_EXTRA_SCRIPT, timeoutMs, signal);
          const first = rows[0];
          if (isRecord(first)) {
            if (typeof first.Gateway === "string" && first.Gateway.trim() !== "") {
              defaultGateway = first.Gateway.trim();
            }
            if (Array.isArray(first.Dns)) {
              dnsServers = first.Dns.filter((v): v is string => typeof v === "string" && v.trim() !== "");
            }
          }
        } catch {
          // Conserva la información base de Node aunque fallen extras
        }
      }

      return {
        hostname: os.hostname(),
        interfaces,
        ...(defaultGateway ? { defaultGateway } : {}),
        ...(dnsServers && dnsServers.length > 0 ? { dnsServers } : {}),
      };
    },
    async readProcesses(signal?: AbortSignal): Promise<readonly ProcessInfo[]> {
      requireWindows("Process listing");
      const rows = await runPowerShellJson(PS_PROCESSES_SCRIPT, timeoutMs, signal);
      const list: ProcessInfo[] = [];
      for (const r of rows) {
        if (!isRecord(r) || typeof r.Pid !== "number" || typeof r.Name !== "string") continue;
        list.push({
          pid: r.Pid,
          name: r.Name.trim(),
          cpuSec: typeof r.Cpu === "number" && Number.isFinite(r.Cpu) ? r.Cpu : 0,
          memoryBytes: typeof r.Mem === "number" && Number.isFinite(r.Mem) ? r.Mem : 0,
          ...(typeof r.Title === "string" && r.Title.trim() !== "" ? { windowTitle: r.Title.trim() } : {}),
        });
      }
      return list;
    },
    async readPorts(signal?: AbortSignal): Promise<readonly PortInfo[]> {
      requireWindows("Listening ports inspection");
      const rows = await runPowerShellJson(PS_PORTS_SCRIPT, timeoutMs, signal);
      const list: PortInfo[] = [];
      for (const r of rows) {
        if (!isRecord(r) || typeof r.Port !== "number") continue;
        const protocol = r.Proto === "udp" ? "udp" : "tcp";
        list.push({
          protocol,
          localAddress: typeof r.Addr === "string" ? r.Addr : "0.0.0.0",
          localPort: r.Port,
          ...(typeof r.State === "string" ? { state: r.State } : {}),
          pid: typeof r.Pid === "number" ? r.Pid : 0,
          ...(typeof r.Proc === "string" && r.Proc.trim() !== "" ? { processName: r.Proc.trim() } : {}),
        });
      }
      return list;
    },
  };
}
