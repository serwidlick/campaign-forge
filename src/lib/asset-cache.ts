/**
 * Blob URLs for images read through Rust (campaign assets, or a GM's assets
 * over the network). Player permission can change without a path changing.
 * Only reuse player URLs within the same player source or GM preview.
 */
type Reader = (path: string) => Promise<ArrayBuffer>;
const urls = new Map<string, { reader: Reader | null; url: Promise<string> }>();

export function cachedAssetUrl(
  scope: string,
  path: string,
  load: Reader,
  type?: string,
): Promise<string> {
  const key = `${scope}:${path}`;
  const reader = scope === "player" ? load : null;
  const previous = urls.get(key);
  if (previous?.reader === reader) return previous.url;
  if (previous)
    void previous.url.then(
      (url) => URL.revokeObjectURL(url),
      () => {},
    );
  const url = load(path).then((buf) =>
    URL.createObjectURL(new Blob([buf], type ? { type } : undefined)),
  );
  url.catch(() => {
    if (urls.get(key)?.url === url) urls.delete(key);
  });
  urls.set(key, { reader, url });
  return url;
}
