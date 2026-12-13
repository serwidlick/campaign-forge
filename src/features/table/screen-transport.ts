import type { ScreenTransport } from "../../../src-tauri/web/screen.js";
import { table } from "@/lib/tauri";
import type { ScreenTable } from "./ScreenLobby";

// Match table/receiver.rs. Preserve the status so that a stale frame, a
// disconnected display and an interrupted poll take different recovery paths.
function response(buffer: ArrayBuffer) {
  const header = new DataView(buffer);
  const status = header.getUint16(0);
  const png = header.getUint8(2) === 1;
  const offset = 7 + header.getUint32(3);
  const headers = new Headers({
    "Content-Type": png ? "image/png" : "application/json",
  });
  if (offset > 7)
    headers.set(
      "X-Screen-Frame",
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
