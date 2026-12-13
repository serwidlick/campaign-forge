import type { HostStatus } from "@/lib/types";

function browserAddress(value: string) {
  try {
    const url = new URL(value.includes("://") ? value : `http://${value}`);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return `${url.origin}/`;
    }
  } catch {
    // A bad address should leave the other addresses usable.
  }
  return null;
}

/** Both QR codes follow the same address choice, including an HTTPS origin
 * supplied by the host. Neither URL contains the room code. */
export function tableAddresses(host: HostStatus | null, choice: string | null) {
  const nameUrl = host?.hostName
    ? browserAddress(`${host.hostName}:${host.port}`)
    : null;
  const ips = (host?.addresses ?? [])
    .map(browserAddress)
    .filter((url) => url !== null);
  const browserUrls = nameUrl ? [nameUrl, ...ips] : ips;
  const browserUrl =
    choice && browserUrls.includes(choice) ? choice : (browserUrls[0] ?? null);
  const screenUrl = browserUrl ? new URL("/screen", browserUrl).href : null;
  return { nameUrl, browserUrls, browserUrl, screenUrl };
}
