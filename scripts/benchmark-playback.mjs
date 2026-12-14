// Offline experiment only. No media is saved, published or sent to a screen.
// node scripts/benchmark-playback.mjs file.mp4 [--seconds 120] [--runs 3] [--amd] [--ffmpeg path]
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const maxBytes = 2 * 1024 * 1024;
const maxUnits = 4 * 3600 + 4;

class BenchmarkError extends Error {}
const invalid = () => {
  throw new BenchmarkError("Unexpected or incomplete fragmented MP4 output.");
};

// Accept only the small, 32-bit boxes emitted by this experiment. A read
// from the OS pipe may contain a partial box or several complete boxes.
async function* boxes(stream, hash) {
  const header = Buffer.alloc(8);
  let box = header;
  let used = 0;
  for await (const chunk of stream) {
    hash.update(chunk);
    for (let pos = 0; pos < chunk.length;) {
      const count = chunk.copy(box, used, pos);
      used += count;
      pos += count;
      if (used < box.length) continue;
      if (box === header) {
        const size = header.readUInt32BE();
        if (size <= 8) invalid();
        if (size > maxBytes)
          throw new BenchmarkError("MP4 box exceeds the 2 MiB screen limit.");
        box = Buffer.allocUnsafe(size);
        header.copy(box);
      } else {
        yield box;
        box = header;
        used = 0;
      }
    }
  }
  if (used) invalid();
}

function child(data, name) {
  while (data.length >= 8) {
    const size = data.readUInt32BE();
    if (size < 8 || size > data.length) invalid();
    if (data.toString("latin1", 4, 8) === name) return data.subarray(8, size);
    data = data.subarray(size);
  }
  invalid();
}

function codec(moov, video) {
  let data = moov.subarray(8);
  for (const name of ["trak", "mdia", "minf", "stbl", "stsd"])
    data = child(data, name);
  if (data.length < 8 || data.readUInt32BE(4) !== 1) invalid();
  const entry = child(data.subarray(8), video ? "avc1" : "mp4a");
  if (!video) return "AAC";
  const config = child(entry.subarray(78), "avcC");
  if (config.length < 5 || config[0] !== 1 || (config[4] & 3) !== 3) invalid();
  return "avc1." + config.toString("hex", 1, 4).toUpperCase();
}

// Match the Rust trial's slice-only check for copied video. It cannot
// prove independent decoding, exact timestamps or the absence of private data.
function startsWithIdr(data) {
  let first;
  while (data.length >= 5) {
    const size = data.readUInt32BE();
    const type = data[4] & 31;
    if (
      !size ||
      size > data.length - 4 ||
      data[4] & 128 ||
      (type !== 1 && type !== 5)
    )
      invalid();
    first ??= type === 5;
    data = data.subarray(size + 4);
  }
  if (data.length || first === undefined) invalid();
  return first;
}

export async function inspect(stream, video) {
  const hash = createHash("sha256");
  let expected = "ftyp",
    name,
    bytes = 0,
    units = 0,
    fragments = 0;
  let group = 0,
    largest = 0,
    moof = 0;
  for await (const box of boxes(stream, hash)) {
    if (box.toString("latin1", 4, 8) !== expected) invalid();
    bytes += box.length;
    if (expected === "ftyp") expected = "moov";
    else if (expected === "moov") {
      if (bytes > maxBytes) invalid();
      name = codec(box, video);
      expected = "moof";
    } else if (expected === "moof") {
      moof = box.length;
      expected = "mdat";
    } else {
      fragments++;
      if (!video || startsWithIdr(box.subarray(8))) {
        group = 0;
        units++;
      }
      if (!units) throw new BenchmarkError("Video does not start on an IDR.");
      group += moof + box.length;
      if (group > maxBytes || units + 1 > maxUnits)
        throw new BenchmarkError("Grouped output exceeds the screen limits.");
      largest = Math.max(largest, group);
      expected = "moof";
    }
  }
  if (!units || expected !== "moof") invalid();
  return {
    codec: name,
    bytes,
    units,
    fragments,
    largest,
    sha256: hash.digest("hex"),
  };
}

// Keep related FFmpeg options together so they can be compared with encode.rs.
// prettier-ignore
function trackOptions(video, mode, seconds) {
  const flags = "+empty_moov+default_base_moof+skip_trailer";
  const trim = "start=0.000:end=" + seconds.toFixed(3);
  if (!video) {
    const audio = mode === "copy"
      ? ["-c:a", "copy", "-bsf:a", "aac_adtstoasc"]
      : ["-threads", "2", "-af", "atrim=" + trim + ",asetpts=PTS-STARTPTS",
        "-c:a", "aac", "-ac", "2", "-ar", "48000", "-b:a", "160k"];
    return ["-map", "0:a:0", "-vn", ...audio, "-frag_duration",
      mode === "copy" ? "3000000" : "1000000", "-movflags", flags];
  }
  const picture = ["-map", "0:V:0", "-an"];
  if (mode === "copy") picture.push("-c:v", "copy");
  else {
    const scale = "scale=w=min(iw\\,1920):h=min(ih\\,1080):force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1";
    picture.push("-vf", "trim=" + trim + ",fps=30,setpts=PTS-STARTPTS," + scale);
    if (mode === "amd")
      picture.push("-c:v", "h264_amf", "-profile:v", "constrained_baseline");
    else
      picture.push("-threads", String(mode), "-c:v", "libx264", "-preset", "veryfast",
        "-profile:v", "baseline", "-keyint_min", "30", "-sc_threshold", "0");
    picture.push("-level:v", "4.0", "-bf", "0", "-pix_fmt", "yuv420p", "-g", "30",
      "-b:v", "3000k", "-maxrate", "5000k", "-bufsize", "5000k");
  }
  return [...picture, "-bsf:v", "filter_units=remove_types=6", "-video_track_timescale", "90000",
    "-movflags", flags + "+frag_keyframe" + (mode === "copy" ? "+negative_cts_offsets" : "")];
}

// FFmpeg reports can write media paths to disk even at low log levels.
const env = { ...process.env };
delete env.FFREPORT;
const options = { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] };

// Both remux passes must reach at least the encode sample. FFmpeg's last
// output timestamp may precede the track end by a few reordered frames.
export function outputSeconds(ok, progress, seconds) {
  const final = progress.split(/^progress=continue$/m).at(-1);
  const us = Number(/^out_time_us=(\d+)$/m.exec(final)?.[1]);
  if (
    !ok ||
    !/^progress=end$/m.test(final) ||
    !Number.isSafeInteger(us) ||
    us < seconds * 1e6 - 150_000
  )
    throw new BenchmarkError(
      "Incomplete output. Check both tracks and sample length.",
    );
  return us / 1e6;
}

async function measure(config, video, mode) {
  const { file, ffmpeg, seconds, signal } = config;
  signal.throwIfAborted();
  const start = performance.now();
  // prettier-ignore
  const proc = spawn(ffmpeg, [
    "-nostdin", "-hide_banner", "-v", "quiet", "-xerror",
    "-threads", "2", "-filter_threads", "2", "-protocol_whitelist", "file",
    "-f", "mov", "-i", file, "-map_metadata", "-1", "-map_metadata:s", "-1",
    "-map_chapters", "-1", "-sn", "-dn", "-fflags", "+bitexact",
    ...trackOptions(video, mode, seconds),
    ...(mode === "copy" ? ["-avoid_negative_ts", "disabled"] : []),
    "-progress", "pipe:2", "-nostats", "-f", "mp4", "pipe:1",
  ], { ...options, signal, timeout: 12 * 3600 * 1000 });
  const exit = new Promise((done) => {
    proc.on("error", () => done(false));
    proc.on("close", (code) => done(code === 0));
  });
  // Keep only the final progress record. Never print the process output.
  let progress = "";
  proc.stderr.on("data", (data) => {
    progress = (progress + data).slice(-2048);
  });
  try {
    const stats = await inspect(proc.stdout, video);
    const output = outputSeconds(await exit, progress, seconds);
    return {
      ...stats,
      outputSeconds: output,
      elapsed: (performance.now() - start) / 1000,
    };
  } finally {
    proc.kill();
    await exit;
  }
}

const usage =
  "Use node scripts/benchmark-playback.mjs <local.mp4> [--seconds 120] [--runs 3] [--amd] [--ffmpeg path]";
function configuration() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      seconds: { type: "string", default: "120" },
      runs: { type: "string", default: "3" },
      amd: { type: "boolean" },
      ffmpeg: { type: "string" },
    },
  });
  const seconds = Number(values.seconds),
    runs = Number(values.runs);
  const file = resolve(positionals[0] ?? "");
  if (
    positionals.length !== 1 ||
    extname(file).toLowerCase() !== ".mp4" ||
    /^[\\/]{2}/.test(file) ||
    positionals[0].includes("://") ||
    !Number.isInteger(seconds) ||
    seconds < 1 ||
    seconds > 14400 ||
    !Number.isInteger(runs) ||
    runs < 1 ||
    runs > 10 ||
    !statSync(file, { throwIfNoEntry: false })?.isFile()
  )
    throw new BenchmarkError(usage);
  return {
    file,
    ffmpeg: values.ffmpeg ?? env.CAMPAIGN_FORGE_FFMPEG ?? "ffmpeg",
    seconds,
    runs,
    amd: values.amd,
  };
}

async function benchmark(config) {
  const version = execFileSync(config.ffmpeg, ["-version"], {
    ...options,
    timeout: 10000,
  })
    .toString()
    .match(/^ffmpeg version ([\w.+-]+)/)?.[1];
  if (!version) throw new BenchmarkError("Cannot identify FFmpeg.");
  console.log(
    "Isolated FFmpeg + pipe hashing and grouping only. No delivery, approval or playback validation.",
  );
  console.log(
    "Node",
    process.version,
    "FFmpeg",
    version,
    "logical CPUs",
    availableParallelism(),
  );
  console.log(
    "Encode sample in seconds",
    config.seconds,
    "Remux runs two untrimmed passes. Full input duration is unverified.",
  );
  const cpus = availableParallelism();
  const threads =
    cpus === 1 ? 1 : Math.min(8, Math.max(2, Math.ceil(cpus / 2)));
  const profiles = [...new Set([2, threads, 8])];
  console.log("Estimated app encoder threads", threads);
  const rows = [];
  let amd = config.amd;
  for (let run = 1; run <= config.runs; run++) {
    async function time(label, video, mode) {
      const { elapsed, sha256, ...stats } = await measure(config, video, mode);
      const previous = rows.find((row) => row.label === label);
      if (previous && mode === "copy" && previous.sha256 !== sha256)
        throw new BenchmarkError("Remux digest changed between runs.");
      rows.push({ run, label, seconds: +elapsed.toFixed(3), ...stats, sha256 });
    }
    await time("AAC", false, 2);
    for (const n of run % 2 ? profiles : [...profiles].reverse())
      await time("CPU " + n, true, n);
    if (amd) {
      try {
        await time("AMD", true, "amd");
      } catch {
        config.signal.throwIfAborted();
        amd = false;
        console.log(
          "AMD unavailable or invalid output. Skipping hardware measurements.",
        );
      }
    }
    await time("Remux video", true, "copy");
    await time("Remux audio", false, "copy");
  }
  console.table(rows.map(({ sha256, ...row }) => row));
  const totals = [];
  for (const [video, audio] of [
    ...profiles.map((n) => ["CPU " + n, "AAC"]),
    ["AMD", "AAC"],
    ["Remux video", "Remux audio"],
  ]) {
    const pairedRuns = rows
      .filter((row) => row.label === video)
      .map((row) => {
        const paired = rows.find((r) => r.run === row.run && r.label === audio);
        return {
          seconds: row.seconds + paired.seconds,
          coverage: Math.min(row.outputSeconds, paired.outputSeconds),
        };
      });
    if (pairedRuns.length !== config.runs) continue;
    const median = (values) => {
      values.sort((a, b) => a - b);
      const mid = Math.floor(values.length / 2);
      return values.length % 2
        ? values[mid]
        : (values[mid - 1] + values[mid]) / 2;
    };
    totals.push({
      serial: video + " + " + audio,
      scope:
        video === "Remux video" ? "untrimmed" : config.seconds + " s sample",
      medianSeconds: +median(pairedRuns.map((r) => r.seconds)).toFixed(3),
      realtimeMultiple: +median(
        pairedRuns.map((r) => r.coverage / r.seconds),
      ).toFixed(2),
    });
  }
  console.table(totals);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await benchmark({ ...configuration(), signal: controller.signal });
  } catch (error) {
    console.error(
      controller.signal.aborted
        ? "Stopped."
        : error instanceof BenchmarkError
          ? error.message
          : "Check local FFmpeg and H.264/AAC input. " + usage,
    );
    process.exitCode = 1;
  }
}
