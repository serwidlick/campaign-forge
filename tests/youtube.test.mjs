import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable, Writable } from "node:stream";
import { download, selectStreams } from "../src-tauri/youtube/import.mjs";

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

async function run({ details, formats = [picture, sound], limit = 1e6 } = {}) {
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
  const result = await download(client, id, "video", 720, limit, output);
  return { result, requested, bytes: Buffer.concat(written) };
}

test("the helper streams bounded packets in video and audio order", async () => {
  const { result, requested, bytes } = await run();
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

test("an MP4 with sound fits the cap without an extra audio download", async () => {
  const combined = { ...picture, hasAudio: true, contentLength: 65537 };
  const { result, requested, bytes } = await run({
    formats: [combined, { ...sound, contentLength: 25 }],
    limit: 65537,
  });
  assert.equal(result, 0);
  assert.deepEqual(requested, [combined]);
  const header = JSON.parse(bytes.subarray(4, 4 + bytes.readUInt32BE(0)));
  assert.deepEqual(header, { title: "Test", total: 65537, muxed: true });
});

test("a split pair one byte over budget falls back to a fitting 720p picture", async () => {
  const oversized = { ...picture, bitrate: 4100000, contentLength: 65538 };
  const fitting = { ...picture, bitrate: 2100000, contentLength: 65537 };
  const track = { ...sound, contentLength: 25 };
  const { result, requested } = await run({
    formats: [oversized, fitting, track],
    limit: 65562,
  });
  assert.equal(result, 0);
  assert.deepEqual(requested, [fitting, track]);
});

test("selection tries smaller audio, combined MP4 and lower resolutions before failing", () => {
  const video = { ...picture, contentLength: 80 };
  const high = { ...sound, audioBitrate: 192, contentLength: 21 };
  const low = { ...sound, contentLength: 20 };
  const combined = { ...picture, hasAudio: true, contentLength: 98 };
  const small = { ...picture, height: 360, contentLength: 40 };
  const formats = [video, high, low, combined, small];
  assert.deepEqual(selectStreams(formats, "video", 720, 100), [video, low]);
  assert.deepEqual(selectStreams(formats, "video", 720, 99), [combined]);
  assert.deepEqual(selectStreams(formats, "video", 720, 97), [small, high]);
  assert.deepEqual(selectStreams(formats, "silent", 720, 79), [small]);
  assert.deepEqual(selectStreams(formats, "audio", 720, 20), [low]);
});

test("oversized pairs are distinguished from missing compatible tracks before download", async () => {
  const video = { ...picture, contentLength: 80 };
  const track = { ...sound, contentLength: 21 };
  for (const [formats, error] of [
    [[video, track], 11],
    [[{ ...picture, contentLength: 100 }, sound], 11],
    [[video], 12],
  ]) {
    const { result, requested, bytes } = await run({ formats, limit: 100 });
    assert.equal(result, error);
    assert.deepEqual(requested, []);
    assert.equal(bytes.length, 0);
  }
});

test("ineligible sources and declared oversize clips never start a download", async () => {
  for (const options of [
    { details: { id: "other" } },
    { details: { isLive: true } },
    { details: { isAgeRestricted: true } },
    { details: { isUpcoming: true } },
    { details: { lengthSeconds: 14401 } },
    { formats: [{ ...picture, contentLength: 2000000 }, sound] },
    { formats: [{ ...picture, isDrm: true }, sound] },
  ]) {
    const { result, requested, bytes } = await run(options);
    assert.notEqual(result, 0);
    assert.deepEqual(requested, []);
    assert.equal(bytes.length, 0);
  }
});

test("a truncated stream or unknown length exceeding the byte cap fails", async () => {
  assert.notEqual((await run({ limit: 65537 })).result, 0);
  assert.notEqual(
    (await run({ formats: [{ ...picture, contentLength: 70000 }, sound] }))
      .result,
    0,
  );
});
