/** Protección SSRF: IPs privadas o reservadas y validación de la URL remota (DNS incluido). */

import dns from "node:dns";
import net from "node:net";
import { errorMessage } from "../../../core/utils.ts";

interface LookupAddress {
  readonly address: string;
  readonly family: number;
}


export type LookupLike = (hostname: string) => Promise<readonly LookupAddress[]>;


/** Comprueba si una IP literal pertenece a rangos privados, loopback, link-local o no enrutables. */
export function isPrivateOrReservedIp(ipRaw: string): boolean {
  const ip = ipRaw.replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  const ver = net.isIP(ip);
  if (ver === 4) {
    const parts = ip.split(".").map(Number);
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmark 198.18.0.0/15
    if (a >= 224) return true; // multicast/reserved
    return false;
  }
  if (ver === 6) {
    if (ip === "::" || ip === "::1") return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
    if (mapped) return isPrivateOrReservedIp(mapped[1]);
    if (ip.startsWith("fc") || ip.startsWith("fd")) return true; // ULA fc00::/7
    if (/^fe[89ab]/.test(ip)) return true; // link-local fe80::/10
    if (ip.startsWith("ff")) return true; // multicast
    return false;
  }
  return true;
}


export const defaultLookupHost: LookupLike = async (hostname) => {
  const results = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family }));
};


export async function validateRemoteUrl(
  rawUrl: string,
  lookupHost: LookupLike,
  allowPrivateNetwork: boolean,
): Promise<{ readonly ok: true; readonly url: URL } | { readonly ok: false; readonly message: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, message: `Invalid URL: '${rawUrl}'.` };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, message: `Only http and https URLs are supported (got '${parsed.protocol}').` };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, message: "URLs containing embedded credentials are not allowed." };
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!hostname) {
    return { ok: false, message: "URL is missing a hostname." };
  }

  if (!allowPrivateNetwork) {
    if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
      return { ok: false, message: `[DENIED] Refusing download from local/private host '${hostname}'.` };
    }
    if (net.isIP(hostname) !== 0) {
      if (isPrivateOrReservedIp(hostname)) {
        return { ok: false, message: `[DENIED] Refusing download from private or loopback IP '${hostname}'.` };
      }
    } else {
      let resolved: readonly LookupAddress[];
      try {
        resolved = await lookupHost(hostname);
      } catch (error) {
        return { ok: false, message: `Could not resolve hostname '${hostname}': ${errorMessage(error)}` };
      }
      if (resolved.length === 0) {
        return { ok: false, message: `Hostname '${hostname}' resolved to no addresses.` };
      }
      for (const addr of resolved) {
        if (isPrivateOrReservedIp(addr.address)) {
          return {
            ok: false,
            message: `[DENIED] Hostname '${hostname}' resolved to private/reserved address '${addr.address}'.`,
          };
        }
      }
    }
  }

  return { ok: true, url: parsed };
}

