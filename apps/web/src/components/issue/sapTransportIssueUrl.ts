/**
 * The SAP transport tracker mints a canonical `https://sap-transport.local/...` URL for every
 * request, but no web UI answers that host. It identifies the request, it does not open one.
 */
export const SAP_TRANSPORT_SYNTHETIC_HOST = "sap-transport.local";

export interface SapTransportIssueUrl {
  readonly scope: string;
  readonly trkorr: string;
}

const TRANSPORT_PATH = /^\/transport\/([^/]+)\/([^/]+)\/?$/u;

/** The request behind a synthetic tracker URL, or null for any other link. */
export function parseSapTransportIssueUrl(
  rawUrl: string | null | undefined,
): SapTransportIssueUrl | null {
  if (!rawUrl) return null;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.hostname.toLowerCase() !== SAP_TRANSPORT_SYNTHETIC_HOST) return null;
  const match = TRANSPORT_PATH.exec(url.pathname);
  if (match === null) return null;
  try {
    const scope = decodeURIComponent(match[1]!).trim().toLowerCase();
    const trkorr = decodeURIComponent(match[2]!).trim().toUpperCase();
    return scope.length > 0 && trkorr.length > 0 ? { scope, trkorr } : null;
  } catch {
    return null;
  }
}
