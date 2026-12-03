import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { extractAttachmentText, validateAttachment, validateAttachmentMetadata, MAX_ATTACHMENT_BYTES } from "../articleAttachments.js";

describe("private article attachment validation and extraction", () => {
  it("rejects active types, spoofed magic, binary text and oversized files", () => {
    for (const [name, bytes] of [
      ["script.html", Buffer.from("<script>alert(1)</script>")],
      ["image.svg", Buffer.from("<svg/>")],
      ["fake.pdf", Buffer.from("not a pdf")],
      ["fake.jpg", Buffer.from("not an image")],
      ["fake.docx", Buffer.from("not a zip")],
      ["binary.txt", Buffer.from([0, 255])],
      ["empty.txt", Buffer.alloc(0)],
    ] as const) expect(() => validateAttachment(name, bytes)).toThrow();
  });
  it("accepts metadata up to exactly 100 MiB and rejects invalid or oversized lengths", () => {
    expect(MAX_ATTACHMENT_BYTES).toBe(104857600);
    expect(validateAttachmentMetadata("large.pdf", MAX_ATTACHMENT_BYTES).mimeType).toBe("application/pdf");
    for (const size of [0, -1, 1.5, NaN, Infinity, MAX_ATTACHMENT_BYTES + 1]) {
      expect(() => validateAttachmentMetadata("large.pdf", size)).toThrow(/100 MB/);
    }
    // Validation checks length before accessing contents; no 100 MiB allocation.
    expect(() => validateAttachment("large.pdf", {length:MAX_ATTACHMENT_BYTES + 1} as Buffer)).toThrow(/100 MB/);
  });
  it("normalizes filenames without using them as storage paths", () => {
    expect(validateAttachment("../hidden\u202e.txt", Buffer.from("hello"))).toMatchObject({
      name: ".._hidden_.txt", mimeType: "text/plain", extension: "txt",
    });
  });
  it("extracts UTF-8 text and reports truncation, empty text and image limitations", async () => {
    expect(await extractAttachmentText("txt", Buffer.from(" Grüsse\0 world "))).toEqual({text:"Grüsse world", status:"indexed"});
    const long = await extractAttachmentText("txt", Buffer.from("a".repeat(1_000_001)));
    expect(long.status).toBe("partial"); expect(long.text).toHaveLength(1_000_000);
    expect(await extractAttachmentText("png", Buffer.from("image"))).toEqual({text:"",status:"no_text"});
    expect(await extractAttachmentText("txt", Buffer.from(" \n"))).toEqual({text:"",status:"no_text"});
  });
  it("extracts DOCX paragraphs and tables without expanding an archive onto disk", async () => {
    const zip = new JSZip();
    zip.file("word/document.xml", '<w:document xmlns:w="urn:word"><w:p><w:r><w:t>Skalar research</w:t></w:r></w:p><w:tbl><w:p><w:r><w:t>Revenue 42</w:t></w:r></w:p></w:tbl></w:document>');
    const bytes = await zip.generateAsync({type:"nodebuffer"});
    expect(validateAttachment("research.docx", bytes).extension).toBe("docx");
    expect(await extractAttachmentText("docx", bytes)).toEqual({text:"Skalar research\nRevenue 42",status:"indexed"});
  });
  it("does not resolve external XML entities or silently claim failed text is indexed", async () => {
    const zip = new JSZip();
    zip.file("word/document.xml", '<!DOCTYPE doc [<!ENTITY x SYSTEM "file:///etc/passwd">]><doc>&x;</doc>');
    expect(await extractAttachmentText("docx", await zip.generateAsync({type:"nodebuffer"}))).toEqual({text:"",status:"failed"});
    expect(await extractAttachmentText("docx", Buffer.from("bad archive"))).toEqual({text:"",status:"failed"});
  });
});
