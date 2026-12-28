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

/** What the panel says when the host's place on the network changed. */
export function networkNotice(host: HostStatus | null) {
  // Hosts that read their addresses only once leave this out.
  if (host?.onNetwork === false) {
    return {
      title: "This computer isn't on a network. Players can't reach the table.",
      details: ["The table stays open. Connect to Wi-Fi or a cable."],
    };
  }
  if (!host?.addressChange) return null;
  const { people, connected } = host.addressChange;
  const named = host.addresses.some((a) => a.startsWith("https://"));
  const details = [
    named
      ? "The table keeps its HTTPS name. If you manage DNS for that name, point it at this computer's new address."
      : "Phones that opened a number address need to scan the new code.",
  ];
  if (people > 0) {
    details.push(
      `${people} ${people === 1 ? "person was" : "people were"} connected before. ${connected} connected since.`,
    );
  }
  return { title: "Your address changed", details };
}

/** A browser address made of numbers rather than a name. */
function isNumeric(url: string) {
  return /^https?:\/\/[\d.]+[:/]/.test(url);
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
  // A GM picks a number because the name does not open on some phones. When
  // that number goes with the old network, the new one takes its place.
  const fallback =
    (choice && isNumeric(choice) ? ips[0] : null) ?? browserUrls[0] ?? null;
  const browserUrl = choice && browserUrls.includes(choice) ? choice : fallback;
  const screenUrl = browserUrl ? new URL("/screen", browserUrl).href : null;
  return { nameUrl, browserUrls, browserUrl, screenUrl };
}
