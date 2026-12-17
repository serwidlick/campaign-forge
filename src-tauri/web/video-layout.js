// In Fill mode the anchor selects a fraction of the available overhang.
// Scale about that point and clip in the unscaled coordinate system, so
// neighbouring layers are never covered and a playing decoder stays mounted.
export function videoFraming({ fit, crop }) {
  if (fit !== "cover" || !crop)
    return {
      objectFit: fit,
      objectPosition: "",
      transformOrigin: "",
      transform: "",
      clipPath: "",
    };
  const { zoom, x, y } = crop;
  const pivot = x * 100 + "% " + y * 100 + "%";
  const inset = (1 - 1 / zoom) * 100;
  return {
    objectFit: fit,
    objectPosition: pivot,
    transformOrigin: pivot,
    transform: zoom === 1 ? "" : "scale(" + zoom + ")",
    clipPath:
      zoom === 1
        ? ""
        : "inset(" +
          [y, 1 - x, 1 - y, x].map((v) => v * inset + "%").join(" ") +
          ")",
  };
}
