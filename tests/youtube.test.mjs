import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import {
  createClient,
  download,
  selectStreams,
  youtubeFetch,
} from "../src-tauri/youtube/import.mjs";

const media = "https://one.googlevideo.com/videoplayback";

test("media redirects preserve the byte range and cancellation across hosts", async () => {
  const controller = new AbortController();
  const visited = [];
  const options = {
    signal: controller.signal,
    headers: {
      Range: "bytes=123-456",
      "User-Agent": "test",
      "X-Local": "local",
    },
  };
  const reply = await youtubeFetch(media, options, (url, init) => {
    assert.equal(init.redirect, "manual");
    assert.equal(init.headers.get("range"), "bytes=123-456");
    assert.equal(init.headers.get("user-agent"), "test");
    if (visited.length) assert.equal(init.headers.has("x-local"), false);
    visited.push(url.href);
    if (visited.length === 1)
      return Response.redirect(
        "https://two.googlevideo.com/videoplayback?part=1",
        302,
      );
    if (visited.length === 2)
      return new Response(null, {
        status: 307,
        headers: { Location: "?part=2" },
      });
    controller.abort();
    assert.equal(init.signal.aborted, true);
    return new Response("sample", { status: 206 });
  });
  assert.deepEqual(visited, [
    media,
    "https://two.googlevideo.com/videoplayback?part=1",
    "https://two.googlevideo.com/videoplayback?part=2",
  ]);
  assert.equal(reply.status, 206);
  assert.equal(await reply.text(), "sample");
});

test("media redirect checks apply to every hop and stop loops", async () => {
  for (const target of [
    "https://one.googlevideo.com.example.org/path",
    "https://www.youtube.com/watch",
    "http://other.googlevideo.com/path",
    "https://other.googlevideo.com:8080/path",
    "https://name@other.googlevideo.com/path",
  ]) {
    let calls = 0;
    await assert.rejects(
      youtubeFetch(media, {}, () => {
        calls++;
        return Response.redirect(
          calls === 1 ? "https://next.googlevideo.com/track" : target,
        );
      }),
      /Unexpected media address/,
    );
    assert.equal(calls, 2);
  }
  let calls = 0;
  await assert.rejects(
    youtubeFetch(media, {}, () => {
      calls++;
      return Response.redirect(media);
    }),
    /Invalid media redirect/,
  );
  assert.equal(calls, 6);
});

test("metadata requests and writes retain the no-redirect policy", async () => {
  for (const req of [
    new Request("https://www.youtube.com/watch"),
    new Request(media, { method: "POST" }),
  ]) {
    await youtubeFetch(req, undefined, (input, init) => {
      assert.equal(input, req);
      assert.equal(init.redirect, "error");
      return new Response();
    });
  }
});

const id = "aBcDe012_-3";
const picture = {
  container: "mp4",
  videoCodec: "avc1.42C028",
  height: 720,
  hasVideo: true,
  hasAudio: false,
};
const sound = {
  container: "mp4",
  hasVideo: false,
  hasAudio: true,
  audioBitrate: 128,
};

test("the downloader reads successive byte windows across media redirects", async () => {
  const data = Buffer.from("ABCDEFGH");
  const target = "https://two.googlevideo.com/videoplayback?part=a%20b~";
  const visited = [];
  const client = await createClient((input, init) =>
    youtubeFetch(input, init, (url) => {
      if (url.hostname === "one.googlevideo.com")
        return Response.redirect(target);
      visited.push(url.href);
      const range = url.searchParams.get("range");
      if (!range) return new Response(data);
      const [from, to] = range.split("-").map(Number);
      return new Response(data.subarray(from, to + 1));
    }),
  );
  const format = {
    ...sound,
    client: "tv",
    itag: 140,
    contentLength: data.length,
    url: media,
  };
  const info = {
    videoDetails: { id, title: "Test", lengthSeconds: 1 },
    expiresAt: Date.now() + 3600000,
    formats: [format],
  };
  const chunks = [];
  for await (const chunk of client.download(info, { format, chunkSize: 4 }))
    chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks), data);
  assert.deepEqual(visited, [target + "&range=0-3", target + "&range=4-7"]);
});

test("a redirect cannot replace or duplicate the requested byte window", async () => {
  for (const query of ["range=0-3", "range=4-7&range=0-3"]) {
    let calls = 0;
    await assert.rejects(
      youtubeFetch(media + "?range=4-7", {}, () => {
        calls++;
        return Response.redirect(media + "?" + query);
      }),
      /Invalid media range/,
    );
    assert.equal(calls, 1);
  }
});

test("imports choose a compatible picture within the cap and the original audio", () => {
  const formats = [
    { ...picture, height: 1080 },
    { ...picture, videoCodec: "vp09", bitrate: 700000 },
    { ...picture, isDrm: true },
    { ...sound, audioBitrate: 192, audioTrack: { audioIsDefault: false } },
    picture,
    sound,
  ];
  assert.deepEqual(selectStreams(formats, "video", 720), [picture, sound]);
  assert.deepEqual(selectStreams(formats, "silent", 1080), [formats[0]]);
  assert.deepEqual(selectStreams(formats, "audio", 360), [sound]);
  assert.deepEqual(selectStreams(formats, "video", 360), []);
  assert.deepEqual(selectStreams([picture], "video", 720), []);
  const combined = { ...picture, hasAudio: true, height: 360 };
  const portrait = { ...picture, width: 720, height: 1280 };
  assert.deepEqual(selectStreams([portrait], "silent", 720), [portrait]);
  assert.deepEqual(selectStreams([picture, combined], "video", 720), [
    combined,
  ]);
  assert.deepEqual(selectStreams([combined], "audio", 720), [combined]);
});

const warnBytes = 2 * 1024 ** 3;
async function run({
  details,
  formats = [picture, sound],
  threshold = warnBytes,
  confirmed,
} = {}) {
  const requested = [];
  const written = [];
  const client = {
    async getInfo(videoId) {
      assert.equal(videoId, id);
      return {
        videoDetails: { id, title: "Test", lengthSeconds: 60, ...details },
        formats,
      };
    },
    download(_info, { format }) {
      requested.push(format);
      return Readable.from([Buffer.alloc(format.hasVideo ? 65537 : 25)]);
    },
  };
  const output = new Writable({
    highWaterMark: 4,
    write(chunk, _encoding, done) {
      written.push(chunk);
      done();
    },
  });
  const result = await download(
    client,
    id,
    "video",
    720,
    threshold,
    output,
    confirmed,
  );
  return { result, requested, bytes: Buffer.concat(written) };
}

test("the helper streams bounded packets in video and audio order", async () => {
  const { result, requested, bytes } = await run({ confirmed: 0 });
  assert.equal(result, 0);
  assert.deepEqual(requested, [picture, sound]);
  const lengths = [];
  for (let offset = 0; offset < bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    lengths.push(length);
    offset += 4 + length;
    assert.ok(offset <= bytes.length);
  }
  assert.deepEqual(lengths.slice(1), [65536, 1, 0, 25, 0]);
});

test("the CLI flushes every packet and exits despite lingering client handles", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "forge-youtube-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, "import.mjs");
  copyFileSync(
    new URL("../src-tauri/youtube/import.mjs", import.meta.url),
    script,
  );
  // Run the actual entry point against an offline client with a referenced timer.
  const client = join(dir, "node_modules", "@distube", "ytdl-core");
  mkdirSync(client, { recursive: true });
  const size = 2 * 1024 * 1024 + 12345;
  writeFileSync(
    join(client, "index.js"),
    `exports.Ytdl = class {
      async getInfo(id) {
        setInterval(() => {}, 60000);
        if (id === "Unavailable") throw Object.assign(new Error(), { code: "NOT_FOUND" });
        return {
          videoDetails: { id, title: "Test", lengthSeconds: 60 },
          formats: [{ ...${JSON.stringify(picture)}, contentLength: ${size} }],
        };
      }
      *download() {
        yield Buffer.alloc(${size}, 42);
        // Leave the final four-byte terminator buffered until stdout ends.
        process.stdout.cork();
      }
    };`,
  );
  function cli(videoId, ...confirmation) {
    const result = spawnSync(
      process.execPath,
      [script, videoId, "silent", "720", String(size), ...confirmation],
      { windowsHide: true, timeout: 5000, maxBuffer: size + 65536 },
    );
    assert.ifError(result.error);
    return result;
  }
  const preflight = cli(id);
  assert.equal(preflight.status, 0);
  assert.equal(preflight.stdout.length, 4 + preflight.stdout.readUInt32BE(0));
  assert.equal(JSON.parse(preflight.stdout.subarray(4)).total, size);
  const { status, stdout } = cli(id, String(size));
  assert.equal(status, 0);
  let offset = 4 + stdout.readUInt32BE(0);
  const packets = [];
  for (;;) {
    const length = stdout.readUInt32BE(offset);
    offset += 4;
    if (!length) break;
    packets.push(stdout.subarray(offset, offset + length));
    offset += length;
  }
  assert.equal(offset, stdout.length);
  assert.deepEqual(Buffer.concat(packets), Buffer.alloc(size, 42));
  const unavailable = cli("Unavailable");
  assert.equal(unavailable.status, 10);
  assert.equal(unavailable.stdout.length, 0);
});

test("an MP4 with sound below the threshold starts without an extra audio download", async () => {
  const combined = { ...picture, hasAudio: true, contentLength: 65537 };
  const { result, requested, bytes } = await run({
    formats: [combined, { ...sound, contentLength: 25 }],
    threshold: 65538,
  });
  assert.equal(result, 0);
  assert.deepEqual(requested, [combined]);
  const header = JSON.parse(bytes.subarray(4, 4 + bytes.readUInt32BE(0)));
  assert.deepEqual(header, {
    title: "Test",
    total: 65537,
    muxed: true,
    durationMs: 60_000,
  });
});

test("warn before a large split download without silently lowering the quality", async () => {
  const preferred = { ...picture, bitrate: 4100000, contentLength: 65537 };
  const small = { ...picture, bitrate: 2100000, contentLength: 100 };
  const track = { ...sound, contentLength: 25 };
  const options = { formats: [preferred, small, track], threshold: 65562 };
  for (const confirmed of [undefined, 0, 65561, 65563]) {
    const { result, requested, bytes } = await run({ ...options, confirmed });
    assert.equal(result, 0);
    assert.deepEqual(requested, []);
    assert.equal(bytes.length, 4 + bytes.readUInt32BE(0));
    assert.equal(JSON.parse(bytes.subarray(4)).total, 65562);
  }
  const { result, requested } = await run({ ...options, confirmed: 65562 });
  assert.equal(result, 0);
  assert.deepEqual(requested, [preferred, track]);
});

test("large formats stay eligible for video, silent and audio-only imports", () => {
  const video = { ...picture, contentLength: 5 * 1024 ** 3 };
  const high = { ...sound, audioBitrate: 192, contentLength: warnBytes };
  const low = { ...sound, contentLength: 20 };
  const combined = { ...picture, hasAudio: true, contentLength: 98 };
  const small = { ...picture, height: 360, contentLength: 40 };
  const formats = [video, high, low, combined, small];
  assert.deepEqual(selectStreams(formats, "video", 720), [video, high]);
  assert.deepEqual(selectStreams(formats, "video", 360), [small, high]);
  assert.deepEqual(selectStreams(formats, "silent", 720), [video]);
  assert.deepEqual(selectStreams(formats, "audio", 720), [high]);
});

test("the helper reports exact multi-GiB totals or unknown size before downloading", async () => {
  for (const [formats, total] of [
    [
      [
        { ...picture, contentLength: warnBytes - 25 },
        { ...sound, contentLength: 25 },
      ],
      warnBytes,
    ],
    [
      [
        { ...picture, contentLength: "5368709120" },
        { ...sound, contentLength: 25 },
      ],
      5368709145,
    ],
    [[{ ...picture, contentLength: warnBytes }, sound], 0],
    [[picture, sound], 0],
  ]) {
    const { result, requested, bytes } = await run({ formats });
    assert.equal(result, 0);
    assert.deepEqual(requested, []);
    assert.equal(bytes.length, 4 + bytes.readUInt32BE(0));
    assert.equal(JSON.parse(bytes.subarray(4)).total, total);
  }
  assert.equal((await run({ formats: [picture] })).result, 12);
});

test("ineligible sources and malformed lengths never start a download", async () => {
  for (const options of [
    { details: { id: "other" } },
    { details: { isLive: true } },
    { details: { isAgeRestricted: true } },
    { details: { isUpcoming: true } },
    { details: { lengthSeconds: 14401 } },
    { formats: [{ ...picture, contentLength: -1 }, sound] },
    {
      formats: [
        { ...picture, contentLength: Number.MAX_SAFE_INTEGER },
        { ...sound, contentLength: 10 },
      ],
    },
    { formats: [{ ...picture, isDrm: true }, sound] },
  ]) {
    const { result, requested, bytes } = await run(options);
    assert.notEqual(result, 0);
    assert.deepEqual(requested, []);
    assert.equal(bytes.length, 0);
  }
});

test("reject truncated or oversized streams even if the other length is unknown", async () => {
  for (const contentLength of [65536, 70000]) {
    const { result, requested } = await run({
      formats: [{ ...picture, contentLength }, sound],
      confirmed: 0,
    });
    assert.equal(result, 13);
    assert.equal(requested.length, 1);
  }
});
