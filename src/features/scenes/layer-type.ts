import { useEffect, useState } from "react";

import { sceneCaption } from "@/features/map/map-display";
import { sceneCommand } from "@/lib/tauri";

// The host's Ubuntu Light font has 1000 units/em, ascent 932, descent 189.
// ab_glyph sizes by ascent + descent, while SVG sizes by em.
export const unit = 1000 / 1121;
const family = "CampaignSceneUbuntu";
let font: Promise<void> | undefined;
async function install(campaignId: string) {
  const { data } = await sceneCommand<{ data: string }>({
    action: "layerFont",
    campaignId,
  });
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const face = await new FontFace(family, bytes).load();
  document.fonts.add(face);
}

export function useLayerFont(campaignId: string | undefined, needed: boolean) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!needed || !campaignId || !globalThis.FontFace || !document.fonts)
      return;
    let active = true;
    font ??= install(campaignId);
    void font.then(
      () => {
        if (active) setReady(true);
      },
      () => {
        font = undefined;
      },
    );
    return () => {
      active = false;
    };
  }, [campaignId, needed]);
  return ready ? family : "sans-serif";
}

let context: CanvasRenderingContext2D | null | undefined;
function measure(font: string) {
  context ??=
    typeof document === "undefined"
      ? null
      : document.createElement("canvas").getContext("2d");
  const ctx = context;
  if (ctx) {
    ctx.font = "100px " + font;
    ctx.fontKerning = "none";
  }
  return (word: string) =>
    (ctx ? ctx.measureText(word).width / 100 : word.length * 0.52) * unit;
}

// Measure once per label, even while the camera moves. The host uses
// the same tracking for territory names and padding for pin tooltips.
export function mapCaptionSizes(
  font: string,
  label: string,
  territory: boolean,
) {
  const advance = measure(font)(label);
  const count = territory ? Array.from(label).length : 0;
  return sceneCaption.sizes.map(({ fontSize, pinHeight, tracking }) => ({
    fontSize,
    tracking,
    width: advance * fontSize + (territory ? count * tracking : 28),
    height: territory ? fontSize + 8 : pinHeight,
  }));
}

// Mirror the host's discrete type sizes, paragraph breaks, and alignment.
// Measure each word once per edit. There is no IPC on the typing path.
export function wrapLayerText(
  text: string,
  width: number,
  height: number,
  font: string,
) {
  const advance = measure(font);
  const space = advance(" ");
  const words = text
    .replaceAll("\r\n", "\n")
    .replaceAll("\t", "    ")
    .replace(/\n$/, "")
    .split("\n")
    .map((row) =>
      (row.match(/[^ ]* |[^ ]+$/g) ?? []).map((word) => {
        const trimmed = advance(word.trimEnd());
        return {
          word,
          trimmed,
          length: trimmed + (word.endsWith(" ") ? space : 0),
        };
      }),
    );
  sizes: for (const size of [80, 64, 52, 44, 38, 32, 28, 24]) {
    const maxWidth = (width - 36) / size;
    const rows = Math.floor((height - 18) / (1.2 * size));
    if (words.length > rows) continue;
    const lines: string[] = [];
    for (const paragraph of words) {
      let used = 0,
        line = "";
      for (const { word, length, trimmed } of paragraph) {
        if (used + length > maxWidth) {
          if (trimmed > maxWidth) continue sizes;
          if (line) {
            lines.push(line.trimEnd());
            if (lines.length >= rows) continue sizes;
            line = "";
            used = 0;
          }
        }
        used += length;
        line += word;
      }
      lines.push(line.trimEnd());
      if (lines.length > rows) continue sizes;
    }
    return { size, lines };
  }
  return null;
}
