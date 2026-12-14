import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./load-module.mjs";

test("installed sound segments preserve timing, binary data and cancellation", async (t) => {
  const [{ screenTransport }, { table }] = await loadModule([
    "/src/features/table/screen-transport.ts",
    "/src/lib/tauri.ts",
  ]);
  const host = { address: "forge.local:8080", endpoints: ["192.168.1.2:8080"] };
  const send = screenTransport(host);
  const controller = new AbortController();
  const body = { revision: 7, index: 0 };
  const request = () => send("segment", body, controller.signal, "display");
  // Wire format from table/receiver.rs. Android may return a number array.
  const binary = Uint8Array.of(0, 200, 2, 0, 0, 0, 3, 45, 51, 50, 255, 0, 129);
  const rpc = t.mock.method(table, "screenRequest", async () => binary.buffer);
  for (const bytes of [binary.buffer, Array.from(binary)]) {
    rpc.mock.mockImplementationOnce(async () => bytes);
    const segment = await request();
    assert.equal(segment.headers.get("content-type"), "audio/mpeg");
    assert.equal(segment.headers.get("x-screen-start"), "-32");
    assert.equal(segment.headers.has("x-screen-frame"), false);
    assert.deepEqual(
      new Uint8Array(await segment.arrayBuffer()),
      binary.slice(10),
    );
  }
  assert.deepEqual(rpc.mock.calls[0].arguments, [
    host.address,
    host.endpoints,
    "segment",
    body,
    "display",
  ]);
  rpc.mock.mockImplementationOnce(async () => [
    1, 153, 0, 0, 0, 0, 0, 123, 125,
  ]);
  const expired = await request();
  assert.equal(expired.status, 409);
  assert.equal(expired.headers.get("x-screen-start"), null);
  assert.deepEqual(await expired.json(), {});

  const late = request();
  controller.abort();
  await assert.rejects(late, { name: "AbortError" });
});
