import { describe,it,expect,vi,afterEach } from "vitest";
import { extractAttachmentText,validateAttachment,validateAttachmentMetadata } from "../articleAttachments.js";
import { PPTX_MIME } from "../pptxText.js";
import { pptxFixture } from "./fixtures/pptx.js";

describe("bounded inert PPTX extraction",()=>{
  afterEach(()=>vi.unstubAllGlobals());
  it("extracts actual slide order, tables and speaker notes, without external requests",async()=>{
    const fetch=vi.fn();vi.stubGlobal("fetch",fetch);
    const bytes=await pptxFixture().generateAsync({type:"nodebuffer"});
    expect(validateAttachment("research.pptx",bytes).mimeType).toBe(PPTX_MIME);
    const result=await extractAttachmentText("pptx",bytes);
    expect(result).toEqual({status:"indexed",layoutVersion:1,text:"Slide 1\nFirst slide & Zürich\nRevenue 42\fSlide 2\nSecond slide\n\nSpeaker notes\npptxnotesneedle <script>not executable</script>"});
    expect(fetch).not.toHaveBeenCalled();
  });
  it("rejects macro extensions and spoofed ZIP signatures",()=>{
    for(const name of ["a.pptm","a.ppsx","a.ppt"])expect(()=>validateAttachmentMetadata(name,100)).toThrow();
    expect(()=>validateAttachment("a.pptx",Buffer.from("not zip"))).toThrow();
  });
  it.each(["macro","entity","external","traversal","missing","malformed","bomb","many-slides"])("fails closed on %s without claiming searchable contents",async kind=>{
    const zip=pptxFixture();
    if(kind==="macro")zip.file("ppt/vbaProject.bin",Buffer.from("fake macro"));
    if(kind==="entity")zip.file("ppt/slides/slide10.xml",'<!DOCTYPE doc [<!ENTITY x SYSTEM "file:///etc/passwd">]><doc>&x;</doc>');
    if(kind==="external"||kind==="traversal")zip.file("ppt/_rels/presentation.xml.rels",`<Relationships><Relationship Id="second" Type="x/slide" Target="${kind==="external"?"https://169.254.169.254/":"../../private.xml"}" ${kind==="external"?'TargetMode="External"':""}/></Relationships>`);
    if(kind==="missing")zip.remove("ppt/slides/slide10.xml");
    if(kind==="malformed")zip.file("ppt/slides/slide10.xml","<unclosed>");
    if(kind==="bomb")zip.file("ppt/slides/slide10.xml","x".repeat(2*1024*1024+1));
    if(kind==="many-slides")zip.file("ppt/presentation.xml",'<p:presentation xmlns:p="urn:p" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'+Array.from({length:1001},(_,i)=>`<p:sldId r:id="r${i}"/>`).join("")+"</p:presentation>");
    expect(await extractAttachmentText("pptx",await zip.generateAsync({type:"nodebuffer",compression:"DEFLATE"}))).toEqual({text:"",status:"failed"});
  });
  it("bounds ZIP entry allocation before parsing and reports partial text honestly",async()=>{
    const bytes=await pptxFixture().generateAsync({type:"nodebuffer"});
    bytes.writeUInt16LE(10001,bytes.length-22+8);bytes.writeUInt16LE(10001,bytes.length-22+10);
    expect(await extractAttachmentText("pptx",bytes)).toEqual({text:"",status:"failed"});
    const zip=pptxFixture();zip.file("ppt/slides/slide10.xml",'<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:p><a:r><a:t>'+"a".repeat(1_000_001)+"</a:t></a:r></a:p></p:sld>");
    const result=await extractAttachmentText("pptx",await zip.generateAsync({type:"nodebuffer",compression:"DEFLATE"}));
    expect(result.status).toBe("partial");expect(result.text.length).toBe(1_000_000);
  });
});
