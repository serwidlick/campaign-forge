import type { ScreenTransport } from "../../../src-tauri/web/screen.js";
import { table } from "@/lib/tauri";
import type { ScreenTable } from "./ScreenLobby";

// Match table/receiver.rs. The metadata field holds frame JSON for PNGs
// or the signed time to the shared start for sound segments.
const contentTypes = ["application/json", "image/png", "audio/mpeg"];

function response(buffer: ArrayBuffer) {
  const header = new DataView(buffer);
  const status = header.getUint16(0);
  const type = contentTypes[header.getUint8(2)];
  const offset = 7 + header.getUint32(3);
  if (!type || offset > buffer.byteLength)
    throw new Error("Invalid screen response.");
  const headers = new Headers({ "Content-Type": type });
  if (offset > 7)
    headers.set(
      type === "audio/mpeg" ? "X-Screen-Start" : "X-Screen-Frame",
      new TextDecoder().decode(new Uint8Array(buffer, 7, offset - 7)),
    );
  return new Response(new Uint8Array(buffer, offset), { status, headers });
}

export function screenTransport({
  address,
  endpoints,
}: ScreenTable): ScreenTransport {
  return async (action, body, signal, token) => {
    if (signal.aborted) throw new DOMException("Screen closed", "AbortError");
    const bytes = await table.screenRequest(
      address,
      endpoints,
      action,
      body,
      token,
    );
    // Rust bounds the request lifetime. Drop late frames before decoding.
    // A late pair still needs its token to release the host's pending slot.
    if (signal.aborted && action !== "pair")
      throw new DOMException("Screen closed", "AbortError");
    return response(
      Array.isArray(bytes) ? new Uint8Array(bytes).buffer : bytes,
    );
  };
}
