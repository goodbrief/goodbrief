import { describe, expect, it } from "vitest";
import { Headphones, Mail, Rss, Youtube } from "lucide-react";
import { extractYouTubeVideoIds, getSourceIcon, getSourceLabel, isYouTubeUrl } from "./sourceIcons";

describe("source-type presentation", () => {
  it("uses feed type rather than an unrelated episode hostname", () => {
    expect(getSourceIcon("https://media.example.com/episode.mp3", { feedType: "podcast" })?.type).toBe(Headphones);
    expect(getSourceLabel("https://media.example.com/episode.mp3", { feedType: "podcast" })).toBe("media.example.com");
  });

  it("labels synthetic newsletters and legacy content-source rows", () => {
    expect(getSourceIcon("newsletter://weekly", { feedType: "newsletter" })?.type).toBe(Mail);
    expect(getSourceLabel("newsletter://weekly", { feedType: "newsletter" })).toBe("Newsletter");
    expect(getSourceIcon("not-a-url", { contentSource: "youtube" })?.type).toBe(Youtube);
  });

  it("uses an RSS icon for ordinary feed rows instead of a generic globe", () => {
    expect(getSourceIcon("https://example.com/story", { feedType: "rss" })?.type).toBe(Rss);
    expect(getSourceLabel("https://www.example.com/story", { feedType: "rss" })).toBe("example.com");
  });
});

describe("isYouTubeUrl", () => {
  it("accepts common video forms and rejects non-video or malformed ids", () => {
    expect(isYouTubeUrl("https://www.youtube.com/watch?v=kZmj9NTDALo")).toBe("kZmj9NTDALo");
    expect(isYouTubeUrl("https://youtu.be/kZmj9NTDALo?t=10")).toBe("kZmj9NTDALo");
    expect(isYouTubeUrl("https://youtube.com/shorts/kZmj9NTDALo")).toBe("kZmj9NTDALo");
    expect(isYouTubeUrl("https://youtube-nocookie.com/embed/kZmj9NTDALo")).toBe("kZmj9NTDALo");
    expect(isYouTubeUrl("https://youtube.com/@channel")).toBeNull();
    expect(isYouTubeUrl("https://youtube.com/watch?v=bad")).toBeNull();
  });
});

describe("extractYouTubeVideoIds", () => {
  it("extracts unique ids from ordinary article HTML", () => {
    expect(extractYouTubeVideoIds('<p><a href="https://youtu.be/kZmj9NTDALo">Video</a> https://www.youtube.com/watch?v=kZmj9NTDALo&amp;t=4 https://youtube.com/embed/abcdefghijk</p>')).toEqual([
      "kZmj9NTDALo",
      "abcdefghijk",
    ]);
  });
});
