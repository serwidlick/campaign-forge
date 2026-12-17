export function videoFraming(video: {
  fit: "contain" | "cover";
  crop?: { x: number; y: number; zoom: number } | null;
}): {
  objectFit: "contain" | "cover";
  objectPosition: string;
  transformOrigin: string;
  transform: string;
  clipPath: string;
};
