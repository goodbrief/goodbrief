import { describe, expect, it } from "vitest";
import { extractEmbeddedArticleMedia, stripHandledMediaPlaceholders } from "./embeddedMedia";

describe("embedded article media", () => {
  it("resolves the a16z Substack placeholder to its stable video source", () => {
    const html = '<p>Before</p><div data-component-name="VideoEmbedPlayer" id="media-e106b899-d00b-4ebf-be4e-aef5ef3f0839"><div style="height:400px"></div></div><p>After</p>';
    expect(extractEmbeddedArticleMedia(html, "https://www.a16z.news/p/openrouter-and-stripe-the-intelligence"))
      .toEqual([{
        kind: "video",
        key: "substack:https://www.a16z.news:e106b899-d00b-4ebf-be4e-aef5ef3f0839",
        src: "https://www.a16z.news/api/v1/video/upload/e106b899-d00b-4ebf-be4e-aef5ef3f0839/src",
        label: "Embedded video",
      }]);
    expect(stripHandledMediaPlaceholders(html)).toBe("<p>Before</p><p>After</p>");
  });

  it("supports encoded editor placeholders, Vimeo, Loom, and direct video", () => {
    const html = `
      <div class="native-video-embed" data-attrs="{&quot;mediaUploadId&quot;:&quot;aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee&quot;}"></div>
      <iframe src="https://player.vimeo.com/video/123456"></iframe>
      <a href="https://www.loom.com/share/AbC_123">demo</a>
      <video src="/media/demo.mp4"></video>`;
    expect(extractEmbeddedArticleMedia(html, "https://newsletter.example/posts/one", 5).map((item) => item.src)).toEqual([
      "https://newsletter.example/api/v1/video/upload/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/src",
      "https://player.vimeo.com/video/123456",
      "https://www.loom.com/embed/AbC_123",
      "https://newsletter.example/media/demo.mp4",
    ]);
  });

  it("rejects unsafe and arbitrary iframe sources", () => {
    const html = '<iframe src="https://tracker.example/embed/1"></iframe><video src="javascript:alert(1)"></video>';
    expect(extractEmbeddedArticleMedia(html, "https://publisher.example/post")).toEqual([]);
  });
});
