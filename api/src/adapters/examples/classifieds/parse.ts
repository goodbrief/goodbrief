export interface Listing {
  key: string;
  title: string;
}

// The synthetic publisher sends one "title | https://example.test/listings/key" per line.
export function parseListings(body: string): Listing[] {
  if (Buffer.byteLength(body, "utf8") > 16_384) return [];
  const listings = new Map<string, Listing>();
  for (const line of body.split(/\r?\n/)) {
    const match = /^([^|\p{Cc}]{1,120}) \| https:\/\/example\.test\/listings\/([a-z0-9-]{1,64})$/u.exec(line.trim());
    if (!match) continue;
    const [, title, key] = match;
    if (title.trim()) listings.set(key, { key, title: title.trim() });
  }
  return [...listings.values()];
}
