/** Topes, dependencias inyectables y validación de los argumentos de `download_file`. */

import type { UserEnvironment } from "../../../core/environment.ts";
import type { LookupLike } from "./ssrf.ts";

export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 60_000;

export const DEFAULT_DOWNLOAD_MAX_BYTES = 50 * 1024 * 1024;

export const MAX_REDIRECTS = 5;


export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface DownloadFileDeps {
  readonly getAllowedDirectories: () => readonly string[];
  readonly getEnvironment: () => Promise<UserEnvironment>;
  readonly fetchFn?: FetchLike;
  readonly lookupHost?: LookupLike;
  readonly defaultTimeoutMs?: number;
  readonly maxBytes?: number;
  readonly allowPrivateNetwork?: boolean;
}


export interface ParsedDownloadArgs {
  readonly url: string;
  readonly destination?: string;
  readonly folder?: string;
  readonly filename?: string;
  readonly overwrite: boolean;
  readonly maxBytes: number;
  readonly timeoutMs: number;
}


export function parseArgs(
  raw: Record<string, unknown>,
  defaultMaxBytes: number,
  defaultTimeoutMs: number,
): { readonly ok: true; readonly args: ParsedDownloadArgs } | { readonly ok: false; readonly message: string } {
  if (typeof raw.url !== "string" || raw.url.trim() === "") {
    return { ok: false, message: "'url' is required (http or https URL)." };
  }

  let destination: string | undefined;
  if (raw.destination !== undefined && raw.destination !== null) {
    if (typeof raw.destination !== "string" || raw.destination.trim() === "") {
      return { ok: false, message: "'destination' must be a non-empty file path." };
    }
    destination = raw.destination.trim();
  }

  let folder: string | undefined;
  if (raw.folder !== undefined && raw.folder !== null) {
    if (typeof raw.folder !== "string" || raw.folder.trim() === "") {
      return { ok: false, message: "'folder' must be a non-empty folder path or alias." };
    }
    folder = raw.folder.trim();
  }

  if (destination !== undefined && folder !== undefined) {
    return { ok: false, message: "Provide either 'destination' or 'folder', not both." };
  }

  let filename: string | undefined;
  if (raw.filename !== undefined && raw.filename !== null) {
    if (typeof raw.filename !== "string" || raw.filename.trim() === "") {
      return { ok: false, message: "'filename' must be a non-empty file name." };
    }
    filename = raw.filename.trim();
  }

  let overwrite = false;
  if (raw.overwrite !== undefined && raw.overwrite !== null) {
    if (typeof raw.overwrite !== "boolean") return { ok: false, message: "'overwrite' must be true or false." };
    overwrite = raw.overwrite;
  }

  let maxBytes = defaultMaxBytes;
  if (raw.maxBytes !== undefined && raw.maxBytes !== null) {
    if (typeof raw.maxBytes !== "number" || !Number.isInteger(raw.maxBytes) || raw.maxBytes < 1) {
      return { ok: false, message: "'maxBytes' must be a positive integer." };
    }
    maxBytes = Math.min(raw.maxBytes, defaultMaxBytes);
  }

  let timeoutMs = defaultTimeoutMs;
  if (raw.timeoutMs !== undefined && raw.timeoutMs !== null) {
    if (typeof raw.timeoutMs !== "number" || !Number.isInteger(raw.timeoutMs) || raw.timeoutMs < 100) {
      return { ok: false, message: "'timeoutMs' must be an integer >= 100." };
    }
    timeoutMs = Math.min(raw.timeoutMs, 300_000);
  }

  return {
    ok: true,
    args: { url: raw.url.trim(), destination, folder, filename, overwrite, maxBytes, timeoutMs },
  };
}

