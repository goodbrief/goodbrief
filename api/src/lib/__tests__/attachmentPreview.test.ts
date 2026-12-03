import { beforeEach, describe, expect, it, vi } from "vitest";
const one=vi.hoisted(()=>vi.fn());
vi.mock("../db.js",()=>({queryOne:one}));
import { attachmentEvidence, attachmentUrl, getAttachmentPreview, locateAttachmentMatch, textRevision } from "../attachmentPreview.js";
const file={id:"file",article_id:"article",file_name:"Research.pdf",mime_type:"application/pdf",indexing_status:"indexed",text_layout_version:1,extracted_text:"\fOther information\fThe funding round raised 42 million."};
describe("shared attachment passage locations",()=>{
  beforeEach(()=>vi.resetAllMocks());
  it("preserves blank PDF pages and anchors the selected excerpt, not an earlier repeated word",()=>{
    const repeated={...file,extracted_text:"Funding was slow.\fThe funding round raised 42 million."};
    const location=locateAttachmentMatch(repeated,"The <mark>funding</mark> round raised 42 million.");
    expect(location?.page).toBe(2);expect(location?.offset).toBe(repeated.extracted_text.lastIndexOf("funding"));
    expect(locateAttachmentMatch(file,"The <mark>funding</mark> round raised 42 million.")?.page).toBe(3);
    expect(locateAttachmentMatch({...file,text_layout_version:0},"<mark>funding</mark>")?.page).toBeNull();
  });
  it("handles whitespace, unicode, punctuation and inflected words without regex injection",()=>{
    const doc={...file,mime_type:"text/plain",extracted_text:"😀 Zürich\n  investments grew; (a+b) exists."};
    expect(locateAttachmentMatch(doc,"Zürich <mark>investments</mark> grew;")?.offset).toBe(doc.extracted_text.indexOf("investments"));
    expect(locateAttachmentMatch(doc,"<mark>(a+b)</mark>")?.offset).toBe(doc.extracted_text.indexOf("(a+b)"));
    expect(locateAttachmentMatch(doc,"<mark>missing</mark>")).toBeNull();
    expect(locateAttachmentMatch(doc,"No positive highlight")).toBeNull();
  });
  it("links only to authenticated app pages; search evidence never embeds complete text",()=>{
    const evidence=attachmentEvidence({attachment_id:"f",article_id:"a",attachment_text:"private body"},'"a&b"');
    expect(evidence).toEqual({attachment_uri:"goodbrief://article_attachment/f",preview_url:attachmentUrl("a","f",'"a&b"')});
    expect(JSON.stringify(evidence)).not.toContain("private body");
    expect(new URL(evidence.preview_url!).searchParams.get("fileQuery")).toBe('"a&b"');
    expect(textRevision(file)).not.toBe(textRevision({...file,extracted_text:"changed"}));
  });
  it("checks child, parent and feed ownership before computing any context",async()=>{
    one.mockResolvedValue(null);
    await expect(getAttachmentPreview("alice","f",{article:"a"})).rejects.toThrow("File not found");
    expect(one).toHaveBeenCalledTimes(1);
    expect(one.mock.calls[0][0]).toContain("x.user_id=$1");
    expect(one.mock.calls[0][0]).toContain("a.user_id=$1");
    expect(one.mock.calls[0][0]).toContain("f.user_id=$1");
    expect(one.mock.calls[0][1]).toEqual(["alice","f","a"]);
  });
  it("returns bounded contiguous windows and relocates stale revision-bound matches",async()=>{
    const long={...file,mime_type:"text/plain",extracted_text:"start "+"word ".repeat(2500)+"needle ending"};
    one.mockImplementation(async(sql:string,params:unknown[])=>sql.includes("FROM article_attachments")?long:{headline:(params[0] as string).replace("needle","<mark>needle</mark>")});
    const first=await getAttachmentPreview("alice","f",{offset:0});
    expect(first.end_offset-first.offset).toBeLessThanOrEqual(6001);
    const next=await getAttachmentPreview("alice","f",{offset:first.next_offset!,revision:first.location.revision});
    expect(next.offset).toBeLessThanOrEqual(first.end_offset);expect(next.end_offset).toBeGreaterThan(first.end_offset);
    const changed=await getAttachmentPreview("alice","f",{offset:0,revision:"stale",query:"needle"});
    expect(changed.location_changed).toBe(true);expect(changed.location.offset).toBe(long.extracted_text.indexOf("needle"));
    expect(changed.parts.some(p=>p.match&&p.text==="needle")).toBe(true);
  });
  it("uses an injected deadline-bound MCP reader for every query",async()=>{
    const bounded=vi.fn().mockResolvedValue(file);
    await getAttachmentPreview("alice","f",{},bounded);
    expect(one).not.toHaveBeenCalled();expect(bounded).toHaveBeenCalledTimes(1);
  });
});
