import { crc32, deflateSync } from "node:zlib";

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length);
  head.write(type, 4);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])));
  return Buffer.concat([head, data, crc]);
}

/** Put the pieces of a picture where share/scene/stage.rs puts them. */
export function withPieces(png, layout, sheet) {
  const text = Buffer.from(
    typeof layout === "string" ? layout : JSON.stringify(layout),
  );
  const length = Buffer.alloc(4);
  length.writeUInt32BE(text.length);
  const end = png.length - 12;
  return Buffer.concat([
    png.subarray(0, end),
    chunk("cfPc", Buffer.concat([length, text, Buffer.from(sheet)])),
    png.subarray(end),
  ]);
}

/** A picture of one pixel, with or without pieces. */
export function picture(layout, sheet = "sheet") {
  const size = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]);
  const png = Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", size),
    chunk("IDAT", deflateSync(Buffer.from([0, 0]))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  const bytes = layout ? withPieces(png, layout, sheet) : png;
  return new Blob([bytes], { type: "image/png" });
}
