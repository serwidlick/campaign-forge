// Report an isolated Rust scene_latency run. Does not log source material,
// campaign identifiers, credentials, user names, or anything from a real table.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const percentile = (values, fraction) => {
  const ordered = values.toSorted((a, b) => a - b);
  return +(ordered[Math.ceil(ordered.length * fraction) - 1] / 1000).toFixed(1);
};
const pair = (values) =>
  [percentile(values, 0.5), percentile(values, 0.95)].join("/");
const total = (values) => values.reduce((a, b) => a + b, 0);
if (process.argv.length < 3)
  throw Error("Pass the path to one or more scene_latency logs.");
for (const file of process.argv.slice(2)) {
  const input = readFileSync(file, "utf8");
  const measures = Array.from(input.matchAll(/MEASURE (\{[^\n]+\})/g), (m) =>
    JSON.parse(m[1]),
  );
  const stops = Array.from(
    input.matchAll(/SETTLE (\d+) (\d+) ([\d.]+)/g),
    (m) => m.slice(1).map(Number),
  );
  assert.ok(
    input.includes("test result: ok."),
    "Expected a completed workload with every confirmation",
  );
  console.log(file, "· times in ms, median/p95 · slow receiver last");
  const rows = [];
  for (const count of [1, 2, 8]) {
    const samples = measures.filter((m) => m.receivers === count);
    const times = stops
      .filter((s) => s[0] === count)
      .map((s) => Math.round(s[2]));
    assert.equal(times.length, 3, "Use a full run, without CF_SCENE_SMOKE");
    for (const round of [1, 2, 3]) {
      const run = samples.filter((m) => m.round === round);
      assert.equal(
        run.filter((m) => ["caption", "image"].includes(m.kind)).length,
        20,
      );
      assert.ok(
        run.every((m) => m.ack.length === count && m.ack.every((n) => n > 0)),
      );
    }
    for (const kind of ["pan", "annotated", "caption", "image", "all"]) {
      const group =
        kind === "all" ? samples : samples.filter((m) => m.kind === kind);
      const field = (key) => group.map((m) => m[key]);
      assert.ok(group.length);
      const wait = group.map((m) => Math.max(...m.ack));
      rows.push({
        count,
        kind,
        frames: group.length,
        gm: pair(field("gm")),
        render: pair(field("render")),
        encode: pair(field("encode")),
        paint: pair(wait),
        scans: total(field("scans")),
        MiB: +(total(field("bytes")) / 1048576).toFixed(2),
        coalesced: total(field("coalesced")),
      });
    }
    console.log(
      count,
      "TVs · settled",
      times,
      "· paint",
      Array.from({ length: count }, (_, i) =>
        pair(samples.map((m) => m.ack[i])),
      ).join(" "),
      "· pan medians by round",
      [1, 2, 3].map((r) =>
        percentile(
          samples
            .filter((m) => m.kind === "pan" && m.round === r)
            .map((m) => m.gm),
          0.5,
        ),
      ),
    );
  }
  console.table(rows);
}
