// Desktop child process. Only a validated video ID crosses the process
// boundary. Rust owns the temporary files, conversion and campaign writes.
import { once } from "node:events";
import { pathToFileURL } from "node:url";

// Exit codes are the only errors the app reads. Never forward a service
// response, private URL, stack trace or arbitrary title to the UI as an error.
const unavailable = 10;
const tooLarge = 11;
const noFormat = 12;
const failed = 13;
const wrongRuntime = 14;

function secureAddress(url) {
  return (
    url.protocol === "https:" && !url.port && !url.username && !url.password
  );
}

const mediaHost = (url) => url.hostname.endsWith(".googlevideo.com");

// ytdl-core requests each chunk with a range query parameter. If a redirect
// drops it, the server can repeat the first chunk and still pass size checks.
function preserveMediaRange(source, target) {
  const requested = source.searchParams.getAll("range");
  if (!requested.length) return;
  const [range] = requested;
  const supplied = target.searchParams.getAll("range");
  if (
    requested.length !== 1 ||
    !/^\d+-\d+$/.test(range) ||
    supplied.length > 1 ||
    (supplied.length && supplied[0] !== range)
  )
    throw new Error("Invalid media range");
  // Mutating searchParams would re-encode unrelated signed parameters.
  if (!supplied.length)
    target.search += (target.search ? "&" : "?") + "range=" + range;
}

export async function youtubeFetch(input, init, send = fetch) {
  const url = new URL(input instanceof Request ? input.url : input);
  const host = url.hostname;
  if (
    !secureAddress(url) ||
    !(
      host === "youtube.com" ||
      host.endsWith(".youtube.com") ||
      mediaHost(url) ||
      host === "youtubei.googleapis.com" ||
      host === "jnn-pa.googleapis.com" ||
      host.endsWith(".ytimg.com")
    )
  )
    throw new Error("Unexpected media address");
  // YouTube can move a track to another media server, including mid-range.
  // Keep metadata requests and all writes on their original host.
  const method =
    init?.method ?? (input instanceof Request ? input.method : "GET");
  if (!mediaHost(url) || !["GET", "HEAD"].includes(method))
    return send(input, { ...init, redirect: "error" });

  const request = new Request(input, init);
  const { signal } = request;
  const headers = new Headers();
  for (const name of ["range", "if-range", "user-agent", "accept"]) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  let current = url;
  for (let redirects = 0; ; redirects++) {
    const response = await send(current, {
      method,
      signal,
      headers: redirects ? headers : request.headers,
      redirect: "manual",
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location || redirects >= 5) throw new Error("Invalid media redirect");
    current = new URL(location, current);
    if (!secureAddress(current) || !mediaHost(current))
      throw new Error("Unexpected media address");
    if (method === "GET") preserveMediaRange(url, current);
  }
}

export async function createClient(fetch = youtubeFetch) {
  const { Ytdl } = await import("@distube/ytdl-core");
  return new Ytdl({ fetch });
}

export function selectStreams(formats, mode, quality, limit = Infinity) {
  const mp4 = formats.filter(
    (f) =>
      f.container === "mp4" && !f.isLive && !f.isHLS && !f.isDrm && !f.isOtf,
  );
  const hasSound = (f) => f.hasAudio && f.audioTrack?.audioIsDefault !== false;
  const audio = mp4
    .filter(hasSound)
    .sort(
      (a, b) =>
        Number(a.hasVideo) - Number(b.hasVideo) ||
        (b.audioBitrate ?? 0) - (a.audioBitrate ?? 0) ||
        (a.height ?? 0) - (b.height ?? 0),
    );
  // Every selected stream must contain at least one byte. Bound unknown
  // lengths as they arrive rather than excluding them up front.
  const minimumBytes = (f) => f.contentLength || 1;
  if (mode === "audio") {
    const track = audio.find((f) => minimumBytes(f) <= limit);
    return track ? [track] : [];
  }
  const h264 = (f) => Number(f.videoCodec?.startsWith("avc1") ?? false);
  const shortEdge = (f) => Math.min(f.width ?? f.height, f.height);
  const separate = audio.filter((f) => !f.hasVideo);
  const pictures = mp4
    .filter(
      (f) =>
        f.hasVideo &&
        shortEdge(f) > 0 &&
        shortEdge(f) <= quality &&
        minimumBytes(f) <= limit,
    )
    .sort(
      (a, b) =>
        shortEdge(b) - shortEdge(a) ||
        h264(b) - h264(a) ||
        Number(a.hasAudio) - Number(b.hasAudio) ||
        (b.bitrate ?? 0) - (a.bitrate ?? 0),
    );
  for (const video of pictures) {
    if (mode === "silent" || hasSound(video)) return [video];
    const remaining = limit - minimumBytes(video);
    const track = separate.find((f) => minimumBytes(f) <= remaining);
    if (track) return [video, track];
  }
  return [];
}

// One length-prefixed metadata record followed by one stream per requested
// track. A zero length terminates each track. Await backpressure throughout.
async function write(output, bytes) {
  if (!output.write(bytes)) await once(output, "drain");
}

async function packet(output, bytes) {
  const header = Buffer.alloc(4);
  header.writeUInt32BE(bytes.length);
  await write(output, header);
  if (bytes.length) await write(output, bytes);
}

export async function download(client, id, mode, quality, limit, output) {
  if (
    !/^[\w-]{11}$/.test(id) ||
    !["video", "silent", "audio"].includes(mode) ||
    ![360, 720, 1080].includes(quality) ||
    !Number.isSafeInteger(limit) ||
    limit < 1
  )
    return failed;
  const info = await client.getInfo(id);
  const details = info.videoDetails;
  if (
    details.id !== id ||
    details.isLive ||
    details.isUpcoming ||
    details.isAgeRestricted ||
    !(details.lengthSeconds > 0)
  )
    return unavailable;
  if (details.lengthSeconds > 14400) return tooLarge;
  const streams = selectStreams(info.formats, mode, quality, limit);
  if (!streams.length) {
    // Only suggest a lower quality if the size limit ruled out playable tracks.
    return selectStreams(info.formats, mode, quality).length
      ? tooLarge
      : noFormat;
  }
  const total = streams.every((f) => f.contentLength)
    ? streams.reduce((n, f) => n + f.contentLength, 0)
    : 0;
  const title = Array.from(details.title).slice(0, 100).join("");
  const muxed = mode === "video" && streams.length === 1;
  const durationMs = Math.round(details.lengthSeconds * 1000);
  await packet(
    output,
    Buffer.from(JSON.stringify({ title, total, muxed, durationMs })),
  );
  let received = 0;
  for (const format of streams) {
    let size = 0;
    for await (const chunk of client.download(info, { format })) {
      size += chunk.length;
      received += chunk.length;
      if (received > limit) return tooLarge;
      for (let offset = 0; offset < chunk.length; offset += 65536)
        await packet(output, chunk.subarray(offset, offset + 65536));
    }
    if (!size || (format.contentLength && size !== format.contentLength))
      return failed;
    await packet(output, Buffer.alloc(0));
  }
  return 0;
}

async function run([id, mode, quality, limit]) {
  const [major, minor, patch] = process.versions.node.split(".").map(Number);
  if (!(
    major >= 26 ||
    (major === 24 && minor >= 15) ||
    (major === 22 && (minor > 22 || (minor === 22 && patch >= 2)))
  ))
    return wrongRuntime;
  try {
    return await download(
      await createClient(),
      id,
      mode,
      Number(quality),
      Number(limit),
      process.stdout,
    );
  } catch (err) {
    return [
      "NOT_FOUND",
      "PRIVATE",
      "AGE_RESTRICTED",
      "LOGIN_REQUIRED",
    ].includes(err?.code)
      ? unavailable
      : failed;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  // Rust waits for EOF and the exit status before starting FFmpeg. The client
  // can leave handles open, but exiting before stdout finishes can lose the
  // last packet even when write() never signalled backpressure.
  process.stdout.on("error", () => process.exit(failed));
  const status = await run(process.argv.slice(2));
  process.stdout.end((error) => process.exit(error ? failed : status));
}
