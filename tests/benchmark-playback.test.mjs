import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { inspect, outputSeconds } from "../scripts/benchmark-playback.mjs";

const script = fileURLToPath(
  new URL("../scripts/benchmark-playback.mjs", import.meta.url),
);

function box(kind, ...parts) {
  const data = Buffer.concat([Buffer.alloc(4), Buffer.from(kind), ...parts]);
  data.writeUInt32BE(data.length);
  return data;
}

const avc = box(
  "avc1",
  Buffer.alloc(78),
  box("avcC", Buffer.from([1, 77, 64, 31, 255])),
);
const stsd = box("stsd", Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), avc);
const moov = ["stbl", "minf", "mdia", "trak", "moov"].reduce(
  (data, name) => box(name, data),
  stsd,
);
const init = Buffer.concat([box("ftyp", Buffer.from("iso5")), moov]);
const fragment = (nal, size = 0) =>
  Buffer.concat([
    box("moof", Buffer.alloc(8)),
    box("mdat", Buffer.from([0, 0, 0, 1, nal]), Buffer.alloc(size)),
  ]);

test("the offline probe groups non-IDR tails and hashes bytes across pipe boundaries", async () => {
  const bytes = Buffer.concat([
    init,
    fragment(0x65),
    fragment(0x41),
    fragment(0x65),
  ]);
  const stream = Array.from(bytes, (value) => Buffer.from([value]));
  assert.deepEqual(await inspect(stream, true), {
    codec: "avc1.4D401F",
    bytes: bytes.length,
    units: 2,
    fragments: 3,
    largest: fragment(0x65).length * 2,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
});

test("the probe rejects incomplete, over-limit and non-random-access starts", async () => {
  const huge = Buffer.from([255, 255, 255, 255, 109, 100, 97, 116]);
  for (const chunks of [
    [init],
    [init, fragment(0x65).subarray(0, -1)],
    [init, fragment(0x41)],
    [init, fragment(0xe5)],
    [init, fragment(0x65, 1)],
    [
      init,
      box("moof", Buffer.alloc(8)),
      box("mdat", Buffer.from([0, 0, 0, 1, 6, 0, 0, 0, 1, 0x65])),
    ],
    [init, fragment(0x65), huge],
    [init, fragment(0x65, 1024 * 1024), fragment(0x41, 1024 * 1024)],
  ])
    await assert.rejects(inspect(chunks, true));
});

test("all passes must reach the sample duration in the final FFmpeg report", () => {
  const report = (us) => `out_time_us=${us}\r\nprogress=end\r\n`;
  assert.equal(outputSeconds(true, report(119_850_000), 120), 119.85);
  assert.equal(outputSeconds(true, report(7_628_554_123), 120), 7628.554123);
  for (const progress of [
    report(1_000_000),
    report(119_849_999),
    "out_time_us=120000000\nprogress=continue\n",
    "out_time_us=120000000\nprogress=continue\n" + report("N/A"),
  ])
    assert.throws(
      () => outputSeconds(true, progress, 120),
      /Incomplete output/,
    );
  assert.throws(() => outputSeconds(false, report(120_000_000), 120));
});

test("the CLI rejects remote input without echoing it", () => {
  const result = spawnSync(
    process.execPath,
    [script, "https://example.invalid/secret-title.mp4"],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /local.mp4/);
  assert.doesNotMatch(result.stderr + result.stdout, /secret-title/);
});

// Opt in explicitly. The default Node suite does not need FFmpeg or a GPU.
const ffmpeg = process.env.CAMPAIGN_FORGE_BENCHMARK_FFMPEG;
test(
  "time software encoding and both full-track remuxes on a synthetic MP4",
  { skip: !ffmpeg },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), "forge-benchmark-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "private-title.mp4");
    const opts = { windowsHide: true, timeout: 90000, encoding: "utf8" };
    // prettier-ignore
    execFileSync(ffmpeg, [
    "-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30000/1001:duration=4",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-c:a", "aac", "-ac", "2",
    "-c:v", "libx264", "-profile:v", "main", "-g", "30", "-bf", "2", file,
  ], opts);
    const report = execFileSync(
      process.execPath,
      [
        script,
        file,
        "--ffmpeg",
        ffmpeg,
        "--seconds",
        "2",
        "--runs",
        "2",
        "--amd",
      ],
      opts,
    );
    assert.doesNotMatch(report, /private-title/);
    assert.match(report, /AMD/);
    assert.match(report, /medianSeconds/);
    assert.match(report, /realtimeMultiple/);
    assert.match(report, /2 s sample/);
    assert.match(report, /untrimmed/);
    assert.match(report, /outputSeconds/);
    assert.match(report, /Full input duration is unverified/);
    for (const label of [
      "CPU 2",
      "CPU 8",
      "Remux video",
      "Remux audio",
      "avc1.4D",
    ])
      assert.ok(report.split(label).length >= 3, label);
  },
);
