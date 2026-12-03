/** One source contract for HTTP creation/edits, MCP and legacy sync records.
 * This parses identifiers only: it never fetches the supplied URL. */
export function normalizeYouTubeUrl(input: string): string {
  const invalid = () => new Error("Enter a YouTube channel URL, @handle, channel ID, playlist URL or show URL.");
  if (typeof input !== "string" || input.length > 4096) throw invalid();
  let raw = input.trim().replace(/^youtube:\/\//i, "");
  const playlist = (id: string) => {
    if (!/^(?:PL|UU|FL|OLAK5uy_)[A-Za-z0-9_-]{8,100}$/.test(id)) throw invalid();
    return `youtube://playlist:${id}`;
  };
  const identifier = (id: string) => {
    if (/^UC[A-Za-z0-9_-]{22}$/.test(id)) return `youtube://${id}`;
    if (/^@[\p{L}\p{M}\p{N}_.-]{1,100}$/u.test(id)) return `youtube://${id}`;
    throw invalid();
  };
  if (raw.startsWith("playlist:")) return playlist(raw.slice(9));
  if (/^(?:PL|UU|FL|OLAK5uy_)[A-Za-z0-9_-]+$/.test(raw)) return playlist(raw);
  if (raw.startsWith("@") || /^UC[A-Za-z0-9_-]+$/.test(raw)) return identifier(raw);
  if (/^(?:www\.|m\.|music\.)?youtube\.com\//i.test(raw)) raw = `https://${raw}`;
  let url: URL;
  try { url = new URL(raw); } catch { throw invalid(); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port
      || !["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"].includes(url.hostname)) throw invalid();
  let parts: string[];
  try { parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent); } catch { throw invalid(); }
  if (parts[0] === "show" && parts.length === 2) return playlist(parts[1].replace(/^VL/, ""));
  if (["playlist", "watch"].includes(parts[0]) && parts.length === 1 && url.searchParams.has("list")) {
    if (url.searchParams.getAll("list").length !== 1) throw invalid();
    return playlist(url.searchParams.get("list")!);
  }
  const suffix = parts.at(-1);
  const allowedTab = ["videos", "featured", "streams", "shorts", "podcasts", "playlists"].includes(suffix || "");
  if (parts[0] === "channel" && (parts.length === 2 || (parts.length === 3 && allowedTab))) return identifier(parts[1]);
  if (parts[0]?.startsWith("@") && (parts.length === 1 || (parts.length === 2 && allowedTab))) return identifier(parts[0]);
  throw invalid();
}
