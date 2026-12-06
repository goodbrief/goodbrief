import { describe, expect, it } from "vitest";
import { readRoute, writeRouteField } from "./navigation";

describe("durable navigation URLs", () => {
  it("keeps listing state scoped to the open feed", () => {
    const link = "?feed=sample&listings=1&listingTab=listings&listingState=%7B%22page%22%3A2%7D";
    expect(readRoute(link)).toMatchObject({ feed: "sample", listings: "1", listingTab: "listings", listingState: '{"page":2}' });
    expect(readRoute(writeRouteField(link, "feed", "another"))).toMatchObject({ listings: null, listingTab: null, listingState: "" });
    expect(writeRouteField(link, "listings", null)).toBe("?feed=sample");
  });
  it("round trips recap filters and clears them when leaving What's New", () => {
    const url=writeRouteField("?view=whatsnew","recapKind","episodes");
    expect(readRoute(url).recapKind).toBe("episodes");
    expect(readRoute(writeRouteField(url,"view","all")).recapKind).toBe("all");
    expect(readRoute("?recapKind=bad").recapKind).toBe("all");
  });
  it("round trips the Audio settings destination without any private feed token", () => {
    const url = writeRouteField(writeRouteField("", "panel", "ai"), "aiTab", "audio");
    expect(url).toBe("?panel=ai&aiTab=audio");
    expect(readRoute(url)).toMatchObject({ panel: "ai", aiTab: "audio" });
  });
  it("restores existing article/email links without consuming them", () => {
    expect(readRoute("?article=old-article").article).toBe("old-article");
    expect(readRoute("?digest=old-recap&action=generate-podcast").view).toBe("whatsnew");
    expect(readRoute("?story=tracked").view).toBe("story");
  });
  it("round trips unicode, folders, search syntax and AND tag filters", () => {
    let url = writeRouteField("", "folder", "Zürich / AI & ML");
    url = writeRouteField(url, "q", '"Skalar" + AI');
    url = writeRouteField(url, "tags", ["a", "b", "a"]);
    expect(readRoute(url)).toMatchObject({ folder: "Zürich / AI & ML", q: '"Skalar" + AI', tags: ["a", "b"] });
  });
  it("validates enums, preserves unrelated authorization parameters, and drops defaults", () => {
    expect(readRoute("?view=bad&panel=bad&aiTab=bad")).toMatchObject({ view: "all", panel: null, aiTab: "recaps" });
    expect(writeRouteField("?mcp_authorize=request&view=unread", "view", "all")).toBe("?mcp_authorize=request");
  });
  it("clears child destinations when changing parents, but not when reselecting", () => {
    expect(readRoute(writeRouteField("?article=a&articleTab=notes&message=m", "article", "b"))).toMatchObject({article:"b",articleTab:"ai",message:null});
    expect(readRoute(writeRouteField("?article=a&articleTab=notes", "article", "a")).articleTab).toBe("notes");
    expect(readRoute(writeRouteField("?digest=d&action=generate-podcast", "view", "all")).digest).toBeNull();
    expect(readRoute(writeRouteField("?article=a&articleTab=files&file=f", "articleTab", "notes")).file).toBeNull();
  });
  it("preserves passage links on reload and clears them when changing files or articles",()=>{
    const link="?article=a&articleTab=files&file=f&fileQuery=Z%C3%BCrich&fileOffset=123&fileRevision=abc";
    expect(readRoute(link)).toMatchObject({file:"f",fileQuery:"Zürich",fileOffset:"123",fileRevision:"abc"});
    for(const [key,value] of [["file","g"],["article","b"],["articleTab","notes"]] as const)
      expect(readRoute(writeRouteField(link,key,value))).toMatchObject({fileQuery:"",fileOffset:"",fileRevision:""});
  });
});
