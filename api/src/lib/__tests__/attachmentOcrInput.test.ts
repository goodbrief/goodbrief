import { describe,it,expect } from "vitest";
import { pdfPageCount,pdfTextPages,hasTextLayer,supportsOcr } from "../attachmentOcrInput.js";
import { parseOcrPage } from "../attachmentOcr.js";
describe("bounded OCR inputs and results",()=>{
  it("preserves physical blank pages and validates the page count",()=>{
    expect(pdfPageCount("Title: Example\nPages:   3\n")).toBe(3);
    expect(pdfTextPages("\fMiddle\fLast\f",3)).toEqual(["","Middle","Last"]);
    for(const n of ["0","201","-1","NaN"])expect(()=>pdfPageCount(`Pages: ${n}`)).toThrow();
  });
  it("skips useful text layers including non-Latin scripts, not page numbers",()=>{
    expect(hasTextLayer("Page 3")).toBe(false);
    expect(hasTextLayer("本文".repeat(125))).toBe(true);
    expect(hasTextLayer("Annual report 2026 — confidential, page 4")).toBe(false);
    expect(hasTextLayer("Text ".repeat(60)+"�".repeat(50))).toBe(false);
    expect(hasTextLayer(" \n\t-".repeat(200))).toBe(false);
  });
  it("does not send arbitrary documents or active formats to the OCR model",()=>{
    for(const type of ["application/pdf","image/jpeg","image/png","image/webp"])expect(supportsOcr(type)).toBe(true);
    for(const type of ["text/html","image/svg+xml","text/plain"])expect(supportsOcr(type)).toBe(false);
  });
  it("accepts blank pages but rejects partial and malformed model output",()=>{
    expect(parseOcrPage('{"text":"","complete":true}')).toBe("");
    expect(parseOcrPage(JSON.stringify({text:"A\fB\0C",complete:true}))).toBe("A B C");
    for(const raw of ['not json','{"text":"cut off","complete":false}','{"text":5,"complete":true}',JSON.stringify({text:"x".repeat(100001),complete:true})])
      expect(()=>parseOcrPage(raw)).toThrow();
  });
});
