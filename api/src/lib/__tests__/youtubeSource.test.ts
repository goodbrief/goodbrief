import { describe, expect, it } from "vitest";
import { normalizeYouTubeUrl } from "../youtubeSource.js";
const playlist = "PLM4u6XbiXf5rnUvH5NLdV_It2QLgbHBDZ";
const channel = `UC${"x".repeat(22)}`;
describe("YouTube source contract", () => {
  it.each([
    `https://www.youtube.com/show/VL${playlist}?sbp=tracking`,
    `youtube://https://www.youtube.com/show/VL${playlist}?sbp=tracking`,
    `https://www.youtube.com/playlist?list=${playlist}&si=tracking`,
    `https://www.youtube.com/watch?v=video&list=${playlist}`,
    `youtube://playlist:${playlist}`, playlist,
  ])("normalizes playlists and legacy show URL %s", input => {
    expect(normalizeYouTubeUrl(input)).toBe(`youtube://playlist:${playlist}`);
  });
  it.each([channel, `youtube://${channel}`, `https://youtube.com/channel/${channel}/videos`])("retains channel %s", input => {
    expect(normalizeYouTubeUrl(input)).toBe(`youtube://${channel}`);
  });
  it.each(["@example", "youtube://@example", "www.youtube.com/@example/videos?si=abc"])('retains handle %s', input => {
    expect(normalizeYouTubeUrl(input)).toBe("youtube://@example");
  });
  it("supports encoded international handles", () => {
    expect(normalizeYouTubeUrl("https://youtube.com/@%E4%B8%AD%E6%96%87")).toBe("youtube://@中文");
  });
  it.each([
    "", "not a source", "https://evil.example/playlist?list=" + playlist,
    "https://youtube.com.evil.example/@example", "https://user:@youtube.com/@example",
    "https://youtube.com/watch?v=singlevideo", "https://youtube.com/@example/unsupported",
    "youtube://UCbad&key=attacker", "https://youtube.com/show/nonsense",
    `https://youtube.com/playlist?list=${playlist}&list=other`, "https://youtube.com/@%ZZ",
  ])("rejects invalid/untrusted source %s", input => expect(() => normalizeYouTubeUrl(input)).toThrow("Enter a YouTube"));
});
