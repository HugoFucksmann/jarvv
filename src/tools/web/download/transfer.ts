/** Escritura del cuerpo por stream a un `.part`, con plazo y cancelación. */

import fs from "node:fs";
import { formatSize, raceAbort } from "../../../core/tools/filePaths.ts";
import { toolFail as fail } from "../../../core/tools/result.ts";
import { MAX_REDIRECTS } from "./args.ts";
import type { FetchLike } from "./args.ts";
import { validateRemoteUrl } from "./ssrf.ts";
import type { LookupLike } from "./ssrf.ts";
import { stop } from "./destination.ts";
import type { Step } from "./destination.ts";

export function createLinkedController(timeoutMs: number, externalSignal?: AbortSignal): {
  readonly controller: AbortController;
  readonly didTimeout: () => boolean;
  readonly cleanup: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error("Download timed out"));
  }, timeoutMs);

  let onExternalAbort: (() => void) | undefined;
  if (externalSignal !== undefined) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      onExternalAbort = () => controller.abort(externalSignal.reason);
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  return {
    controller,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (onExternalAbort !== undefined && externalSignal !== undefined) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    },
  };
}


export async function writeBodyStreamToFile(
  body: ReadableStream<Uint8Array>,
  partPath: string,
  maxBytes: number,
  signal: AbortSignal,
): Promise<number> {
  const reader = body.getReader();
  const ws = fs.createWriteStream(partPath, { flags: "wx" });
  let totalBytes = 0;
  let wsError: Error | undefined;

  ws.on("error", (err) => {
    wsError = err;
  });

  const writeChunk = (chunk: Uint8Array): Promise<void> =>
    new Promise((resolve, reject) => {
      if (wsError !== undefined) {
        reject(wsError);
        return;
      }
      const onError = (err: Error) => {
        ws.removeListener("drain", onDrain);
        reject(err);
      };
      const onDrain = () => {
        ws.removeListener("error", onError);
        resolve();
      };
      ws.once("error", onError);
      if (ws.write(chunk)) {
        ws.removeListener("error", onError);
        ws.removeListener("drain", onDrain);
        resolve();
      } else {
        ws.once("drain", onDrain);
      }
    });

  const closeStream = (): Promise<void> =>
    new Promise((resolve, reject) => {
      if (wsError !== undefined) {
        reject(wsError);
        return;
      }
      const onError = (err: Error) => {
        ws.removeListener("close", onClose);
        reject(err);
      };
      const onClose = () => {
        ws.removeListener("error", onError);
        resolve();
      };
      ws.once("error", onError);
      ws.once("close", onClose);
      ws.end();
    });

  const destroyAndWaitClose = async (): Promise<void> => {
    if (ws.closed) return;
    await new Promise<void>((resolve) => {
      ws.once("close", () => resolve());
      ws.destroy();
    });
  };

  try {
    while (true) {
      if (signal.aborted) throw new Error("Download aborted");
      const readRes = await raceAbort(reader.read(), signal);
      if (readRes.aborted) throw new Error("Download aborted");
      const { done, value } = readRes.value;
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        throw new Error(`Download exceeded maxBytes limit (${formatSize(maxBytes)}).`);
      }
      await writeChunk(value);
    }
    await closeStream();
    return totalBytes;
  } catch (err) {
    try {
      await reader.cancel();
    } catch {
      // ignore cancel errors during cleanup
    }
    await destroyAndWaitClose();
    throw err;
  } finally {
    reader.releaseLock();
  }
}

interface FetchContext {
  readonly fetchFn: FetchLike;
  readonly lookupHost: LookupLike;
  readonly allowPrivate: boolean;
  readonly signal: AbortSignal;
}


/** GET con redirecciones manuales: cada salto revalida la URL (no se llega a una red privada por un redirect). */
export async function fetchFollowingRedirects(startUrl: string, ctx: FetchContext): Promise<Step<{ readonly response: Response; readonly finalUrl: URL }>> {
  let currentUrl = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const urlCheck = await validateRemoteUrl(currentUrl, ctx.lookupHost, ctx.allowPrivate);
    if (!urlCheck.ok) {
      return stop(fail(urlCheck.message, urlCheck.message.startsWith("[DENIED]") ? { reason: "denied" } : {}));
    }
    const finalUrl = urlCheck.url;

    const res = await ctx.fetchFn(finalUrl.toString(), { method: "GET", redirect: "manual", signal: ctx.signal });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      if (!loc) return stop(fail(`Redirect (${res.status}) missing Location header.`));
      if (hop === MAX_REDIRECTS) return stop(fail(`Too many redirects (max ${MAX_REDIRECTS}).`));
      currentUrl = new URL(loc, finalUrl).toString();
      continue;
    }
    return { ok: true, value: { response: res, finalUrl } };
  }
  return stop(fail("Download did not produce an HTTP response."));
}
