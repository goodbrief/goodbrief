import { describe, expect, it } from "vitest";
import { xHandle, xPostAuthor, xPostContent, xRecapAttributionRule } from "../xAttribution.js";
import { htmlToRecapText } from "../xml.js";

describe("X attribution", () => {
  it("resolves supplied authors and only uses owner fallback for a matching author ID", () => {
    expect(xPostAuthor({author_id:"other"},{other:{username:"original"}},"owner","followed")).toBe("original");
    expect(xPostAuthor({author_id:"owner"},{},"owner","followed")).toBe("followed");
    expect(xPostAuthor({author_id:"other"},{},"owner","followed")).toBeNull();
    expect(xPostAuthor(undefined,{},"owner","followed")).toBeNull();
    expect(xPostAuthor({text:"Mention @someone"},{},"owner","followed")).toBeNull();
    for(const value of ["@foo","foo/bar",'foo" onclick="x',"x".repeat(16),null,13]) expect(xHandle(value)).toBeNull();
  });
  it("keeps original, reposter and quoted author distinct through recap text extraction", () => {
    const html=xPostContent({text:"Analysis",author:"original",isRepost:true,reposter:"followed",quoted:{text:"Quoted claim",author:"quoted",id:"100"}});
    const text=htmlToRecapText(html);
    expect(text).toContain("Original X author: @original · Reposted by: @followed");
    expect(text).toContain("Quoted X author: @quoted\nQuoted claim");
    expect(html).toContain('href="https://x.com/original"');
    expect(html).toContain('href="https://x.com/i/status/100"');
  });
  it("does not invent missing authors and escapes all content", () => {
    const html=xPostContent({text:'<script>alert(1)</script> @mentioned',author:null,isRepost:true,reposter:"followed",quoted:{text:'<img onerror="x">',author:'bad"handle',id:'1"onclick="x'}});
    expect(html).toContain("Original X author:</strong> Unknown (not supplied)");
    expect(html).not.toContain("<script>");expect(html).not.toContain("<img");
    expect(html).not.toContain('href="https://x.com/i/status/');
    expect(xPostContent({text:"Comment",author:"owner",isRepost:false,quoteUnavailable:true})).toContain("Quoted post unavailable");
  });
  it("adds the rule for native X and agent reports, not unrelated sources", () => {
    for(const feed_type of ["x","agent_news"]) {
      const rule=xRecapAttributionRule([{feed_type}]);
      expect(rule).toContain("include the supported @handle inline");
      expect(rule).toContain("normal numbered citations");
      expect(rule).toContain("never invent it");
      expect(rule).toContain("no single author");
      expect(rule).toContain("not verification or endorsement");
    }
    expect(xRecapAttributionRule([{feed_type:"rss"}])).toBe("");
    expect(xRecapAttributionRule([])).toBe("");
  });
});
