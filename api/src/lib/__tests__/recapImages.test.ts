import { describe, expect, it } from "vitest";
import { renderRecapEmailGallery, suppliedXPhotos, suppliedXPhotoUrl } from "../recapImages.js";
const photo = "https://pbs.twimg.com/media/HWyR5s1WEAAw4n2.jpg";
const preview = "https://pbs.twimg.com/news_img/2119881687438155776/k_e0OQcX?format=jpg&name=orig";
const article = {title: "Sample item", content: `![Sample photo](${photo})\n![Link preview](${preview})`};
describe("delivered X images in the shared recap gallery", () => {
  it("extracts the delivered photo and query-string link preview in order, with captions", () => {
    expect(suppliedXPhotos(article.content, article.title)).toEqual([
      { url: photo, caption: "Sample photo", alt: "Sample photo" }, { url: preview, caption: "Link preview", alt: "Link preview" },
    ]);
  });
  it("supports inert HTML and escaped captions, deduplicates and never follows prose links", () => {
    const content = `<img src="${preview.replace(/&/g, "&amp;")}" alt="Car &amp; detail">\n![](${preview})\n[another photo](${photo})`;
    expect(suppliedXPhotos(content, "Fallback title")).toEqual([{ url: preview, caption: "Car & detail", alt: "Car & detail" }]);
    expect(suppliedXPhotos(`![](${photo})`, "Fallback title")[0].alt).toBe("Fallback title");
  });
  it.each(["http://pbs.twimg.com/media/a.jpg", "https://pbs.twimg.com.evil.test/media/a.jpg", "https://user:@pbs.twimg.com/media/a.jpg",
    "https://pbs.twimg.com:8443/media/a.jpg", "https://127.0.0.1/media/a.jpg", "https://storage.googleapis.com/private/photo.jpg?token=secret",
    "https://www.netcarshow.com/photo.jpg", "javascript:alert(1)", "data:image/png;base64,xxx", "https://pbs.twimg.com/media/a.svg",
    "https://pbs.twimg.com/profile_images/a.jpg", "https://pbs.twimg.com/media/a.jpg?token=secret", "https://pbs.twimg.com/media/a.jpg#x"])("rejects unsafe or non-photo URLs: %s", url => {
    expect(suppliedXPhotoUrl(url)).toBeNull();
    expect(suppliedXPhotos(`![Car](${url})`, "Car")).toEqual([]);
  });
  it("does not treat code, comments or script/template contents as supplied photos", () => {
    const img = `![Car](${photo})`;
    expect(suppliedXPhotos(`\`\`\`md\n${img}\n\`\`\`\n<!-- ${img} -->\n\`${img}\`\n<script>${img}</script><template>${img}</template>`, "Car")).toEqual([]);
  });
  it("renders cited images with escaped captions in email", () => {
    const html = renderRecapEmailGallery([{url: photo, caption: "<Sample>", portrait: true},
      {url: preview, alt: "Sample", portrait: true}]);
    expect(html).toContain("&lt;Sample&gt;");
    expect(html).toContain('width="50%"');
    expect(html).toContain('alt="Sample"');
  });
});
