/** Validación de los argumentos de `system_info`. */

import { DEFAULT_ITEMS_LIMIT, MAX_ITEMS_LIMIT, SYSTEM_SECTIONS, SERVICE_STATUS_FILTERS, PROCESS_SORT_FIELDS, PORT_PROTOCOLS } from "./types.ts";
import type { SystemSection, ServiceStatusFilter, ProcessSortField, PortProtocolFilter } from "./types.ts";

export interface ParsedSystemArgs {
  readonly section: SystemSection;
  readonly status: ServiceStatusFilter;
  readonly sortBy: ProcessSortField;
  readonly protocol: PortProtocolFilter;
  readonly nameFilter?: string;
  readonly limit: number;
}

export function parseArgs(
  raw: Record<string, unknown>,
): { readonly ok: true; readonly args: ParsedSystemArgs } | { readonly ok: false; readonly message: string } {
  if (typeof raw.section !== "string" || !(SYSTEM_SECTIONS as readonly string[]).includes(raw.section)) {
    return { ok: false, message: `'section' is required and must be one of: ${SYSTEM_SECTIONS.join(", ")}.` };
  }

  let status: ServiceStatusFilter = "running";
  if (raw.status !== undefined && raw.status !== null) {
    if (typeof raw.status !== "string" || !(SERVICE_STATUS_FILTERS as readonly string[]).includes(raw.status)) {
      return { ok: false, message: `'status' must be one of: ${SERVICE_STATUS_FILTERS.join(", ")}.` };
    }
    status = raw.status as ServiceStatusFilter;
  }

  let sortBy: ProcessSortField = "memory";
  if (raw.sortBy !== undefined && raw.sortBy !== null) {
    if (typeof raw.sortBy !== "string" || !(PROCESS_SORT_FIELDS as readonly string[]).includes(raw.sortBy)) {
      return { ok: false, message: `'sortBy' must be one of: ${PROCESS_SORT_FIELDS.join(", ")}.` };
    }
    sortBy = raw.sortBy as ProcessSortField;
  }

  let protocol: PortProtocolFilter = "all";
  if (raw.protocol !== undefined && raw.protocol !== null) {
    if (typeof raw.protocol !== "string" || !(PORT_PROTOCOLS as readonly string[]).includes(raw.protocol)) {
      return { ok: false, message: `'protocol' must be one of: ${PORT_PROTOCOLS.join(", ")}.` };
    }
    protocol = raw.protocol as PortProtocolFilter;
  }

  let nameFilter: string | undefined;
  if (raw.nameFilter !== undefined && raw.nameFilter !== null) {
    if (typeof raw.nameFilter !== "string") return { ok: false, message: "'nameFilter' must be a string." };
    if (raw.nameFilter.trim() !== "") nameFilter = raw.nameFilter.trim().toLowerCase();
  }

  let limit = DEFAULT_ITEMS_LIMIT;
  if (raw.limit !== undefined && raw.limit !== null) {
    if (typeof raw.limit !== "number" || !Number.isInteger(raw.limit) || raw.limit < 1) {
      return { ok: false, message: `'limit' must be a positive integer (max ${MAX_ITEMS_LIMIT}).` };
    }
    limit = Math.min(raw.limit, MAX_ITEMS_LIMIT);
  }

  return {
    ok: true,
    args: {
      section: raw.section as SystemSection,
      status,
      sortBy,
      protocol,
      nameFilter,
      limit,
    },
  };
}

