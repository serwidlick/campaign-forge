// A picture with a battle map or a turn order can arrive in pieces: a still
// picture, and small sprites for the tokens, tags and turn marks on it. A turn
// or a move then only says where they go. When the GM drags a map, this slides
// the still picture and gets only the parts that came into view. The host makes
// all of it in share/scene/stage.rs and change.rs, and draws the same thing for a
// screen that cannot.

// The private PNG chunk "cfPc". Every other reader of the picture skips it.
const piecesChunk = 0x63665063;
const glideTime = 220;

export function supportsPieces({ Blob, CanvasRenderingContext2D }) {
  return !!CanvasRenderingContext2D && !!Blob?.prototype.arrayBuffer;
}

/** The sprites and their places from a picture, if it has any. */
export async function piecesIn(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  for (let at = 8; at + 12 <= bytes.length;) {
    const start = at + 8;
    const end = start + view.getUint32(at);
    if (end > bytes.length) return;
    if (view.getUint32(at + 4) === piecesChunk) {
      const sheet = start + 4 + view.getUint32(start);
      const text = new TextDecoder().decode(bytes.subarray(start + 4, sheet));
      return { ...JSON.parse(text), sheet: bytes.subarray(sheet, end) };
    }
    at = end + 4;
  }
}

/** A canvas that stands in for the picture's image, and can move its pieces. */
export async function openPieces(window, still, layout, animated) {
  const { document, performance, Image, URL } = window;
  const width = still.naturalWidth,
    height = still.naturalHeight;
  const [canvas, context] = surface(width, height);
  Object.assign(canvas, { naturalWidth: width, naturalHeight: height });
  const [base, under] = surface(width, height);
  under.drawImage(still, 0, 0);
  // Every sprite of this picture by number, as a part of a decoded sheet.
  const sprites = new Map();
  let { tag, items, base: name } = layout;
  // The host counts the changes to the still picture of this screen.
  let number = 0;
  // How far each moving token still is from its place.
  let offsets = new Map();
  let frame;

  function surface(width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw Error("This screen cannot draw pieces.");
    return [canvas, context];
  }

  // Decode an image and use it at once. It can lose its decoded pixels while
  // it is not on the page.
  async function decoded(data) {
    let bytes = data;
    if (typeof data === "string") {
      const text = window.atob(data);
      bytes = new Uint8Array(text.length);
      for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    }
    const type = bytes[0] === 0xff ? "image/jpeg" : "image/png";
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return image;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function learn({ sheet, sprites: places }) {
    const image = await decoded(sheet);
    const [kept, context] = surface(image.naturalWidth, image.naturalHeight);
    context.drawImage(image, 0, 0);
    for (const [id, ...place] of places) sprites.set(id, [kept, ...place]);
  }

  // Slide the maps that moved, then put the new parts on top. Both leave
  // nothing of what was there, because the picture can be see-through.
  function change({ shift, patches }, images) {
    for (const [x, y, w, h, dx, dy] of shift) {
      under.save();
      under.beginPath();
      under.rect(x, y, w, h);
      under.clip();
      under.globalCompositeOperation = "copy";
      under.drawImage(base, x, y, w, h, x + dx, y + dy, w, h);
      under.restore();
    }
    patches.forEach(([x, y, w, h], n) => {
      under.clearRect(x, y, w, h);
      under.drawImage(images[n], x, y, w, h);
    });
  }

  // Where a piece is now. The number 0 is the still picture itself.
  function placed([id, x, y, a, b]) {
    if (!id) return [x, y, a, b];
    const [, , , w, h] = sprites.get(id);
    const [dx, dy] = offsets.get(a) ?? [0, 0];
    return [Math.round(x + dx), Math.round(y + dy), w, h];
  }

  const crosses = ([x, y, w, h], [left, top, width, height]) =>
    x < left + width && left < x + w && y < top + height && top < y + h;

  // Only the area around the moving tokens is drawn while they move.
  function draw(regions) {
    context.save();
    if (regions) {
      context.beginPath();
      for (const region of regions) context.rect(...region);
      context.clip();
    }
    context.clearRect(0, 0, width, height);
    context.drawImage(base, 0, 0);
    for (const item of items) {
      const place = placed(item);
      if (regions && !regions.some((region) => crosses(region, place)))
        continue;
      if (item[0]) {
        const [sheet, ...part] = sprites.get(item[0]);
        context.drawImage(sheet, ...part, ...place);
      } else {
        context.clearRect(...place);
        context.drawImage(base, ...place, ...place);
      }
    }
    context.restore();
  }

  function settle() {
    if (frame === undefined) return;
    window.cancelAnimationFrame(frame);
    frame = undefined;
    offsets.clear();
    draw();
  }

  function glide(moves) {
    const start = performance.now();
    const moving = items.filter(([id, , , token]) => id && moves.has(token));
    function step(now) {
      const left = 1 - Math.max(0, now - start) / glideTime;
      if (left <= 0 || !animated()) return settle();
      const before = moving.map(placed);
      offsets = new Map(
        [...moves].map(([token, move]) => [
          token,
          move.map((distance) => distance * left ** 3),
        ]),
      );
      draw([...before, ...moving.map(placed)]);
      frame = window.requestAnimationFrame(step);
    }
    frame = window.requestAnimationFrame(step);
  }

  function move(next) {
    // Start from where a token is drawn, even halfway through a move. A token
    // stays on its place of a map that slides, and never glides on one that
    // changed all over.
    const { shift = [], patches = [] } = next.still ?? {};
    const seen = new Map();
    for (const item of items) {
      if (!item[0] || !item[3] || (patches.length && !shift.length)) continue;
      const [x, y, w, h] = placed(item);
      const middle = [x + w / 2, y + h / 2, 0, 0];
      const under = shift.find((frame) => crosses(frame, middle));
      const [dx, dy] = under?.slice(4) ?? [0, 0];
      seen.set(item[3] + ":" + item[0], [x + dx, y + dy]);
    }
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    frame = undefined;
    ({ tag, items } = next);
    const moves = new Map();
    if (animated())
      for (const [id, x, y, token] of items) {
        const old = id && token && seen.get(token + ":" + id);
        if (old && !moves.has(token) && (old[0] !== x || old[1] !== y))
          moves.set(token, [old[0] - x, old[1] - y]);
      }
    offsets = new Map(moves);
    draw();
    if (moves.size) glide(moves);
  }

  await learn(layout);
  draw();
  return {
    canvas,
    settle,
    get tag() {
      return tag;
    },
    get still() {
      return number;
    },
    get base() {
      return name;
    },
    /** False when something is missing and the picture is needed again. */
    async receive(next) {
      const { still, fresh } = next;
      if (still ? still.from !== number : next.base !== name) return false;
      const [images] = await Promise.all([
        Promise.all((still?.patches ?? []).map((patch) => decoded(patch[4]))),
        fresh && learn(fresh),
      ]);
      if (next.items.some(([id]) => id && !sprites.has(id))) return false;
      if (still) {
        change(still, images);
        number = still.to;
        name = next.base;
      }
      if (next.tag !== tag) move(next);
      else if (still) draw();
      return true;
    },
  };
}
