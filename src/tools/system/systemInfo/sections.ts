/** Una función por sección de `system_info`: lee con el `SystemReader` y arma el resultado. */

import { BUDGET } from "../../../core/budget.ts";
import { omissionMarker } from "../../../core/text.ts";
import { fitLinesToBudget, formatSize } from "../../../core/tools/filePaths.ts";
import { toolResult, toolFail as fail } from "../../../core/tools/result.ts";
import type { ProviderCallResult } from "../../../core/types/provider.ts";
import { errorMessage } from "../../../core/utils.ts";
import type { SystemSection, HostOsInfo, DiskInfo, SystemReader } from "./types.ts";
import type { ParsedSystemArgs } from "./args.ts";

const DEV_TOOLS_LIST = [
  "git",
  "node",
  "npm",
  "python",
  "pip",
  "java",
  "dotnet",
  "docker",
  "code",
  "go",
  "rustc",
  "cargo",
] as const;

type UnknownValue = { readonly status: "unknown"; readonly reason: string };

export const cancelledResult = (): ProviderCallResult =>
  toolResult({ text: "status: cancelled", raw: "", data: { state: "cancelled", sections: {} } });

export const unknownValue = (reason: string): UnknownValue => ({ status: "unknown", reason });


function formatUptime(sec: number): string {
  const days = Math.floor(sec / 86_400);
  const hours = Math.floor((sec % 86_400) / 3_600);
  const mins = Math.floor((sec % 3_600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

function formatDiskLine(d: DiskInfo): string {
  const label = d.label !== "" ? ` (${d.label})` : "";
  return `${d.letter}${label} [${d.fileSystem}] ${formatSize(d.freeBytes)} free / ${formatSize(d.sizeBytes)} (${d.usedPercent}% used)`;
}

/** Lo que recibe cada sección: el lector del sistema, la señal de cancelación y los argumentos ya validados. */
interface SectionContext {
  readonly reader: SystemReader;
  readonly signal: AbortSignal | undefined;
  readonly args: ParsedSystemArgs;
}

type SectionRunner = (ctx: SectionContext) => Promise<ProviderCallResult>;

const sectionResult = (text: string, raw: string, truncated: boolean, sections: Record<string, unknown>): ProviderCallResult =>
  toolResult({ text, raw, data: { state: "ok", truncated, sections } });

/** Cabecera y líneas ajustadas al presupuesto de texto (con el marcador de lo omitido); `raw` conserva todas las líneas. */
function fitSection(header: string, lines: readonly string[], noun: string) {
  const fitted = fitLinesToBudget(header, lines, BUDGET.summaryMax);
  const omitted = lines.length - fitted.shown.length;
  return {
    text: [header, ...fitted.shown, ...(omitted > 0 ? [omissionMarker(omitted, noun)] : [])].join("\n"),
    raw: [header, ...lines].join("\n"),
    truncated: fitted.truncated,
    shown: fitted.shown.length,
  };
}

/** Una lectura que puede fallar: si la cancelaron es `cancelled`; si falla por otra causa, un error que empieza con `failure`. */
async function guarded(failure: string, signal: AbortSignal | undefined, read: () => Promise<ProviderCallResult>): Promise<ProviderCallResult> {
  try {
    return await read();
  } catch (error) {
    if (signal?.aborted) return cancelledResult();
    return fail(`${failure}: ${errorMessage(error)}`);
  }
}

// ───────────────────────── Lecturas que no abortan la sección si fallan ─────────────────────────

type Safe<T, K extends string> = ({ readonly ok: true } & { readonly [P in K]: T }) | { readonly ok: false; readonly reason: string };

function readHostSafe(reader: SystemReader): Safe<HostOsInfo, "host"> {
  try {
    return { ok: true, host: reader.readHost() };
  } catch (error) {
    return { ok: false, reason: errorMessage(error) };
  }
}

async function readGpusSafe(reader: SystemReader, signal: AbortSignal | undefined): Promise<Safe<readonly string[], "gpus">> {
  try {
    return { ok: true, gpus: await reader.readGpus(signal) };
  } catch (error) {
    return { ok: false, reason: errorMessage(error) };
  }
}

async function readDisksSafe(reader: SystemReader, signal: AbortSignal | undefined): Promise<Safe<readonly DiskInfo[], "disks">> {
  try {
    return { ok: true, disks: await reader.readDisks(signal) };
  } catch (error) {
    return { ok: false, reason: errorMessage(error) };
  }
}

/** CPU, RAM y GPU: si falla una parte, esa parte sale como desconocida; solo si fallan las dos no hay sección. */
async function buildHardware({ reader, signal }: SectionContext) {
  const [hostRes, gpusRes] = [readHostSafe(reader), await readGpusSafe(reader, signal)];
  if (!hostRes.ok && !gpusRes.ok) return { ok: false as const, reason: hostRes.reason };
  const gpusValue = gpusRes.ok ? gpusRes.gpus : unknownValue(gpusRes.reason);
  const gpuText = gpusRes.ok ? (gpusRes.gpus.length > 0 ? gpusRes.gpus.join(", ") : "none detected") : `unknown (${gpusRes.reason})`;

  if (!hostRes.ok) {
    return {
      ok: true as const,
      data: { cpuModel: unknownValue(hostRes.reason), cores: unknownValue(hostRes.reason), totalMemBytes: unknownValue(hostRes.reason), gpus: gpusValue },
      lines: [`CPU: unknown (${hostRes.reason})`, `RAM: unknown (${hostRes.reason})`, `GPU: ${gpuText}`],
    };
  }
  const h = hostRes.host;
  return {
    ok: true as const,
    data: { cpuModel: h.cpuModel, cores: h.cores, totalMemBytes: h.totalMemBytes, freeMemBytes: h.freeMemBytes, gpus: gpusValue },
    lines: [`CPU: ${h.cpuModel} (${h.cores} cores)`, `RAM: ${formatSize(h.freeMemBytes)} free / ${formatSize(h.totalMemBytes)}`, `GPU: ${gpuText}`],
  };
}

function buildOs({ reader }: SectionContext) {
  const hostRes = readHostSafe(reader);
  if (!hostRes.ok) return { ok: false as const, reason: hostRes.reason };
  const h = hostRes.host;
  const userText = typeof h.user === "string" ? h.user : `unknown (${h.user.reason})`;
  return {
    ok: true as const,
    data: { name: h.osName, version: h.osVersion, build: h.osBuild, arch: h.arch, uptimeSec: h.uptimeSec, user: h.user },
    lines: [`OS: ${h.osName} ${h.osVersion} (build ${h.osBuild}, ${h.arch})`, `Uptime: ${formatUptime(h.uptimeSec)}`, `User: ${userText}`],
  };
}

// ───────────────────────── Secciones ─────────────────────────

const datetimeSection: SectionRunner = async ({ reader, signal }) =>
  guarded("Could not read date/time", signal, async () => {
    const dt = reader.readDateTime();
    const sign = dt.utcOffsetMinutes >= 0 ? "+" : "-";
    const absMins = Math.abs(dt.utcOffsetMinutes);
    const offH = String(Math.floor(absMins / 60)).padStart(2, "0");
    const offM = String(absMins % 60).padStart(2, "0");
    const text = [
      "status: ok · section: datetime",
      `Local: ${dt.localDateTime} (UTC${sign}${offH}:${offM})`,
      `Time zone: ${dt.timeZone}`,
      `ISO: ${dt.iso}`,
    ].join("\n");
    return sectionResult(text, text, false, { datetime: dt });
  });

const networkSection: SectionRunner = async ({ reader, signal }) =>
  guarded("Could not read network info", signal, async () => {
    const net = await reader.readNetwork(signal);
    if (signal?.aborted) return cancelledResult();
    const lines: string[] = [`Hostname: ${net.hostname}`];
    if (net.wifiSsid) lines.push(`Wi-Fi SSID: ${net.wifiSsid}`);
    if (net.defaultGateway) lines.push(`Gateway: ${net.defaultGateway}`);
    if (net.dnsServers && net.dnsServers.length > 0) lines.push(`DNS: ${net.dnsServers.join(", ")}`);
    for (const iface of net.interfaces) {
      const tag = iface.internal ? "loopback" : "external";
      lines.push(`[${tag}] ${iface.name}: ${iface.addresses.join(", ")}${iface.mac ? ` (MAC ${iface.mac})` : ""}`);
    }
    const fitted = fitSection(`status: ok · section: network (${net.interfaces.length} interface(s))`, lines, "interfaces");
    return sectionResult(fitted.text, fitted.raw, fitted.truncated, { network: net });
  });

const processesSection: SectionRunner = async ({ reader, signal, args }) =>
  guarded("Could not list processes", signal, async () => {
    const { sortBy, nameFilter, limit } = args;
    const all = await reader.readProcesses(signal);
    if (signal?.aborted) return cancelledResult();
    const filtered = nameFilter ? all.filter((p) => p.name.toLowerCase().includes(nameFilter)) : [...all];
    filtered.sort((a, b) => {
      if (sortBy === "cpu") return b.cpuSec - a.cpuSec || b.memoryBytes - a.memoryBytes;
      if (sortBy === "name") return a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.pid - b.pid;
      return b.memoryBytes - a.memoryBytes || b.cpuSec - a.cpuSec;
    });
    const limited = filtered.slice(0, limit);
    const lines =
      limited.length === 0
        ? ["No matching processes."]
        : limited.map((p) => `PID ${p.pid} · ${p.name} · RAM ${formatSize(p.memoryBytes)} · CPU ${p.cpuSec.toFixed(1)}s${p.windowTitle ? ` · "${p.windowTitle}"` : ""}`);
    const fitted = fitSection(`status: ok · section: processes (showing ${limited.length} of ${filtered.length}, sorted by ${sortBy})`, lines, "procesos");
    return sectionResult(fitted.text, fitted.raw, fitted.truncated || limited.length < filtered.length, {
      processes: { total: filtered.length, shown: Math.min(fitted.shown, limited.length), sortBy, items: limited },
    });
  });

const portsSection: SectionRunner = async ({ reader, signal, args }) =>
  guarded("Could not list ports", signal, async () => {
    const { protocol, nameFilter, limit } = args;
    const all = await reader.readPorts(signal);
    if (signal?.aborted) return cancelledResult();
    const filtered = all
      .filter((p) => protocol === "all" || p.protocol === protocol)
      .filter((p) => !nameFilter || (p.processName?.toLowerCase().includes(nameFilter) ?? false))
      .sort((a, b) => a.localPort - b.localPort || a.protocol.localeCompare(b.protocol));
    const limited = filtered.slice(0, limit);
    const lines =
      limited.length === 0
        ? ["No listening ports matched."]
        : limited.map((p) => `${p.protocol.toUpperCase()} ${p.localAddress}:${p.localPort}${p.state ? ` [${p.state}]` : ""} · PID ${p.pid}${p.processName ? ` (${p.processName})` : ""}`);
    const fitted = fitSection(`status: ok · section: ports (${protocol}, showing ${limited.length} of ${filtered.length})`, lines, "puertos");
    return sectionResult(fitted.text, fitted.raw, fitted.truncated || limited.length < filtered.length, {
      ports: { total: filtered.length, shown: Math.min(fitted.shown, limited.length), protocol, items: limited },
    });
  });

const servicesSection: SectionRunner = async ({ reader, signal, args }) =>
  guarded("Could not read services", signal, async () => {
    const { status, nameFilter, limit } = args;
    const all = await reader.readServices(signal);
    if (signal?.aborted) return cancelledResult();
    const filtered = all
      .filter((s) => status === "all" || s.status.toLowerCase() === status)
      .filter((s) => !nameFilter || s.name.toLowerCase().includes(nameFilter) || s.displayName.toLowerCase().includes(nameFilter))
      .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    const limited = filtered.slice(0, limit);
    const lines = limited.length === 0 ? ["No matching services."] : limited.map((s) => `[${s.status}] ${s.name} — ${s.displayName}`);
    const fitted = fitSection(`status: ok · section: services (${status}) · showing ${limited.length} of ${filtered.length}`, lines, "servicios");
    return sectionResult(fitted.text, fitted.raw, fitted.truncated || limited.length < filtered.length, {
      services: { filter: status, total: filtered.length, shown: Math.min(fitted.shown, limited.length), items: limited },
    });
  });

const devToolsSection: SectionRunner = async ({ reader, signal }) =>
  guarded("Could not check dev tools", signal, async () => {
    const tools = await reader.readDevTools(DEV_TOOLS_LIST, signal);
    if (signal?.aborted) return cancelledResult();
    const lines = tools.map((t) =>
      t.installed === true
        ? `[installed] ${t.name}: ${t.version ?? "yes"}`
        : t.installed === false
          ? `[missing]   ${t.name}`
          : `[unknown]   ${t.name}: ${t.reason ?? "unreadable"}`,
    );
    const installedCount = tools.filter((t) => t.installed === true).length;
    const text = [`status: ok · section: dev_tools (${installedCount}/${tools.length} installed)`, ...lines].join("\n");
    return sectionResult(text, text, false, { dev_tools: tools });
  });

const hardwareSection: SectionRunner = async (ctx) => {
  const hw = await buildHardware(ctx);
  if (ctx.signal?.aborted) return cancelledResult();
  if (!hw.ok) return fail(`Could not read hardware info: ${hw.reason}`);
  const text = ["status: ok · section: hardware", ...hw.lines].join("\n");
  return sectionResult(text, text, false, { hardware: hw.data });
};

const osSection: SectionRunner = async (ctx) => {
  const os = buildOs(ctx);
  if (!os.ok) return fail(`Could not read OS info: ${os.reason}`);
  const text = ["status: ok · section: os", ...os.lines].join("\n");
  return sectionResult(text, text, false, { os: os.data });
};

const disksSection: SectionRunner = async ({ reader, signal }) => {
  const res = await readDisksSafe(reader, signal);
  if (signal?.aborted) return cancelledResult();
  if (!res.ok) return fail(`Could not read disk info: ${res.reason}`);
  const lines = res.disks.length === 0 ? ["No fixed disks detected."] : res.disks.map(formatDiskLine);
  const fitted = fitSection(`status: ok · section: disks (${res.disks.length})`, lines, "discos");
  return sectionResult(fitted.text, fitted.raw, fitted.truncated, { disks: res.disks });
};

/** Hardware, sistema y discos en una sola respuesta: lo que falla sale como desconocido; solo si falla todo es un error. */
const overviewSection: SectionRunner = async (ctx) => {
  const [hw, os, disks] = await Promise.all([buildHardware(ctx), Promise.resolve(buildOs(ctx)), readDisksSafe(ctx.reader, ctx.signal)]);
  if (ctx.signal?.aborted) return cancelledResult();
  if (!hw.ok && !os.ok && !disks.ok) return fail(`Could not read system overview: ${hw.reason}; ${os.reason}; ${disks.reason}`);
  const text = [
    "status: ok · section: overview",
    ...(hw.ok ? hw.lines : [`Hardware: unknown (${hw.reason})`]),
    ...(os.ok ? os.lines : [`OS: unknown (${os.reason})`]),
    ...(disks.ok
      ? disks.disks.length === 0
        ? ["Disks: none detected"]
        : ["Disks:", ...disks.disks.map((d) => `  ${formatDiskLine(d)}`)]
      : [`Disks: unknown (${disks.reason})`]),
  ].join("\n");
  return sectionResult(text, text, false, {
    hardware: hw.ok ? hw.data : unknownValue(hw.reason),
    os: os.ok ? os.data : unknownValue(os.reason),
    disks: disks.ok ? disks.disks : unknownValue(disks.reason),
  });
};

/** Una función por sección: agregar una sección es agregar una fila (y su nombre en `SYSTEM_SECTIONS`). */
export const SECTION_RUNNERS: Record<SystemSection, SectionRunner> = {
  overview: overviewSection,
  hardware: hardwareSection,
  os: osSection,
  disks: disksSection,
  services: servicesSection,
  dev_tools: devToolsSection,
  processes: processesSection,
  ports: portsSection,
  network: networkSection,
  datetime: datetimeSection,
};
