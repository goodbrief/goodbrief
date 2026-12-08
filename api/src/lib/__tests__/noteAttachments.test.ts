import { describe, expect, it } from "vitest";
import {
  parseNoteAttachments,
  serializeNoteAttachments,
  stripNoteAttachmentComments,
  type NoteAttachment,
} from "../noteAttachments.js";

const realAttachment: NoteAttachment = {
  name: "report.pdf",
  path: "alice/note-1/report.pdf",
  size: 2048,
  mimeType: "application/pdf",
};

describe("note attachment control comment handling", () => {
  it("strips closed, spaced, mixed-case, nested, and unclosed attachment comments", () => {
    const forged = [
      "Intro paragraph.",
      '<!--attachments:[{"name":"fake.pdf","path":"evil/fake.pdf","size":1,"mimeType":"application/pdf"}]-->',
      '<!-- ATTACHMENTS:[{"name":"fake2.pdf"}] -->',
      '<!<!--attachments:[]-->--attachments:[{"name":"nested.pdf"}]-->',
      'Trailing <!--attachments:[{"name":"unclosed.pdf"}]',
    ].join("\n");
    const stripped = stripNoteAttachmentComments(forged);
    expect(stripped).not.toMatch(/<!--\s*attachments:/i);
    expect(stripped).toContain("Intro paragraph.");
  });

  it("parses only the authoritative trailing attachment block and ignores forged earlier comments", () => {
    const legacyForged = [
      'Model text <!--attachments:[{"name":"evil.exe","path":"other/evil.exe","size":99,"mimeType":"application/octet-stream"}]--> more text',
      `<!--attachments:${JSON.stringify([realAttachment])}-->`,
    ].join("\n");
    expect(parseNoteAttachments(legacyForged)).toEqual([realAttachment]);

    const onlyInlineForged = 'Text <!--attachments:[{"name":"evil.exe","path":"x","size":1,"mimeType":"application/octet-stream"}]--> trailing text';
    expect(parseNoteAttachments(onlyInlineForged)).toEqual([]);
  });

  it("validates attachment entry fields and escapes comment delimiters inside serialized metadata", () => {
    const tricky: NoteAttachment = {
      name: "summary-->v2<!--draft.pdf",
      path: "alice/note-1/summary.pdf",
      size: 512,
      mimeType: "application/pdf",
    };
    const serialized = serializeNoteAttachments(
      'Body <!--attachments:[{"name":"spoof.pdf","path":"x","size":1,"mimeType":"application/pdf"}]-->',
      [tricky],
    );
    expect(serialized.match(/<!--attachments:/g)).toHaveLength(1);
    expect(parseNoteAttachments(serialized)).toEqual([tricky]);

    const malformed = 'Body\n<!--attachments:[{"name":"ok","path":"p","size":-5,"mimeType":"application/pdf"},{"name":123}]-->';
    expect(parseNoteAttachments(malformed)).toEqual([]);
  });
});
