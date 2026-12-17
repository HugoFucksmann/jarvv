/** Secciones, filtros y formas de datos de `system_info`, más el contrato del lector inyectable. */

export const DEFAULT_SYSTEM_TIMEOUT_MS = 8_000;
export const DEFAULT_ITEMS_LIMIT = 50;
export const MAX_ITEMS_LIMIT = 500;

export const SYSTEM_SECTIONS = [
  "overview",
  "hardware",
  "os",
  "disks",
  "services",
  "dev_tools",
  "network",
  "processes",
  "ports",
  "datetime",
] as const;
export type SystemSection = (typeof SYSTEM_SECTIONS)[number];

export const SERVICE_STATUS_FILTERS = ["running", "stopped", "all"] as const;
export type ServiceStatusFilter = (typeof SERVICE_STATUS_FILTERS)[number];

export const PROCESS_SORT_FIELDS = ["cpu", "memory", "name"] as const;
export type ProcessSortField = (typeof PROCESS_SORT_FIELDS)[number];

export const PORT_PROTOCOLS = ["all", "tcp", "udp"] as const;
export type PortProtocolFilter = (typeof PORT_PROTOCOLS)[number];

export interface HostOsInfo {
  readonly cpuModel: string;
  readonly cores: number;
  readonly totalMemBytes: number;
  readonly freeMemBytes: number;
  readonly osName: string;
  readonly osVersion: string;
  readonly osBuild: string;
  readonly arch: string;
  readonly uptimeSec: number;
  readonly user: string | { readonly status: "unknown"; readonly reason: string };
}

export interface DiskInfo {
  readonly letter: string;
  readonly label: string;
  readonly fileSystem: string;
  readonly sizeBytes: number;
  readonly freeBytes: number;
  readonly usedPercent: number;
}

export interface ServiceInfo {
  readonly name: string;
  readonly displayName: string;
  readonly status: string;
}

export interface DevToolInfo {
  readonly name: string;
  readonly installed: boolean | "unknown";
  readonly version?: string;
  readonly reason?: string;
}

export interface NetworkInterfaceSummary {
  readonly name: string;
  readonly addresses: readonly string[];
  readonly internal: boolean;
  readonly mac?: string;
}

export interface NetworkInfo {
  readonly hostname: string;
  readonly interfaces: readonly NetworkInterfaceSummary[];
  readonly defaultGateway?: string;
  readonly dnsServers?: readonly string[];
  readonly wifiSsid?: string;
}

export interface ProcessInfo {
  readonly pid: number;
  readonly name: string;
  readonly cpuSec: number;
  readonly memoryBytes: number;
  readonly windowTitle?: string;
}

export interface PortInfo {
  readonly protocol: "tcp" | "udp";
  readonly localAddress: string;
  readonly localPort: number;
  readonly state?: string;
  readonly pid: number;
  readonly processName?: string;
}

export interface DateTimeInfo {
  readonly iso: string;
  readonly localDateTime: string;
  readonly timeZone: string;
  readonly utcOffsetMinutes: number;
  readonly unixMs: number;
}

export interface SystemReader {
  readHost(): HostOsInfo;
  readGpus(signal?: AbortSignal): Promise<readonly string[]>;
  readDisks(signal?: AbortSignal): Promise<readonly DiskInfo[]>;
  readServices(signal?: AbortSignal): Promise<readonly ServiceInfo[]>;
  readDevTools(tools: readonly string[], signal?: AbortSignal): Promise<readonly DevToolInfo[]>;
  readNetwork(signal?: AbortSignal): Promise<NetworkInfo>;
  readProcesses(signal?: AbortSignal): Promise<readonly ProcessInfo[]>;
  readPorts(signal?: AbortSignal): Promise<readonly PortInfo[]>;
  readDateTime(): DateTimeInfo;
}

/** El plazo de las lecturas ya viene en el lector (`createDefaultSystemReader`): no hace falta repetirlo acá. */
export interface SystemInfoDeps {
  readonly reader: SystemReader;
}
