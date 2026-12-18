/**
 * Blob URLs for images read through Rust (campaign assets, or a GM's assets
 * over the network). Player permission can change without a path changing.
 * Only reuse player URLs within the same player source or GM preview.
 */
type Reader = (path: string) => Promise<ArrayBuffer>;
const urls = new Map<string, { reader: Reader | null; url: Promise<string> }>();

/** Local readers use the currently open campaign. Its relative paths may
 * name completely different files after a switch, even in a copied campaign. */
export function releaseCampaignAssets() {
  releaseAssets(null);
}

/** Retire all public URLs for one audience when the table or preview changes. */
export function releasePlayerAssets(reader: Reader) {
  releaseAssets(reader);
}

function releaseAssets(reader: Reader | null) {
  for (const [key, entry] of urls) {
    if (entry.reader !== reader) continue;
    urls.delete(key);
    void entry.url.then(
      (value) => URL.revokeObjectURL(value),
      () => {},
    );
  }
}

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
  const url: Promise<string> = load(path).then((buf) => {
    if (urls.get(key)?.url !== url)
      throw new Error(
        reader ? "The player view changed." : "The campaign changed.",
      );
    return URL.createObjectURL(new Blob([buf], type ? { type } : undefined));
  });
  url.catch(() => {
    if (urls.get(key)?.url === url) urls.delete(key);
  });
  urls.set(key, { reader, url });
  return url;
}
