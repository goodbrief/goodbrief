import { c0Controls } from "./controlCharacters.js";
import { openPdf } from "./pdfWorker.js";
import type { Readable } from "node:stream";
const unsafeFilenameChars = new RegExp(String.raw`[${c0Controls}\u007f/\\\u202a-\u202e\u2066-\u2069]`, "g");


export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
export const MAX_ARTICLE_ATTACHMENTS = 20;
const MAX_TEXT_CHARS = 1_000_000;
export class AttachmentInputError extends Error {}
const types: Record<string,string> = {
  pdf:"application/pdf",txt:"text/plain",md:"text/markdown",csv:"text/csv",
  docx:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx:"application/vnd.openxmlformats-officedocument.presentationml.presentation",
  png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",webp:"image/webp",
};

/** Only inert preview types and explicitly supported documents. Never trust the
 * browser's Content-Type, original filename as a path, or Office macros. */
export function validateAttachmentMetadata(name:string, size:number):{name:string;mimeType:string;extension:string} {
  const clean = name.normalize("NFC").replace(unsafeFilenameChars,"_").trim();
  const extension = clean.split(".").pop()?.toLowerCase() || "";
  if(!clean || clean.length>200 || !types[extension]) throw new AttachmentInputError("Supported files: PDF, DOCX, PPTX, TXT, Markdown, CSV, PNG, JPEG and WebP.");
  if(!Number.isSafeInteger(size) || size<1 || size>MAX_ATTACHMENT_BYTES) throw new AttachmentInputError("Choose a non-empty file up to 100 MB.");
  return {name:clean,mimeType:types[extension],extension};
}

export function validateAttachment(name:string, bytes:Buffer):{name:string;mimeType:string;extension:string} {
  const info = validateAttachmentMetadata(name, bytes.length);
  const {extension} = info;
  const magic=bytes.subarray(0,16);
  const valid = extension==="pdf" ? magic.subarray(0,5).toString()==="%PDF-"
    : ["docx","pptx"].includes(extension) ? magic.subarray(0,4).equals(Buffer.from([0x50,0x4b,3,4]))
    : extension==="png" ? magic.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    : ["jpg","jpeg"].includes(extension) ? magic[0]===255 && magic[1]===216 && magic[2]===255
    : extension==="webp" ? magic.subarray(0,4).toString()==="RIFF" && magic.subarray(8,12).toString()==="WEBP"
    : true;
  if(!valid) throw new AttachmentInputError("The file contents do not match its extension.");
  if(["txt","md","csv"].includes(extension)) {
    try {const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);if(text.includes("\0")) throw new Error();}
    catch {throw new AttachmentInputError("Text files must contain valid UTF-8 text, not binary data.");}
  }
  return info;
}

export type AttachmentText = {text:string;status:"indexed"|"partial"|"no_text"|"failed";layoutVersion?:number};
export async function extractAttachmentText(extension:string, bytes:Buffer):Promise<AttachmentText> {
  let text="";
  try {
    if(extension==="pptx")return await (await import("./pptxText.js")).extractPptxText(bytes);
    if(["txt","md","csv"].includes(extension)) text=bytes.toString("utf8");
    else if(extension==="pdf") {
      const pdf = await openPdf(bytes);
      try {
        text = await pdf.text();
      } finally { await pdf.close(); }
    } else if(extension==="docx") {
      const JSZip=(await import("jszip")).default;
      const zip=await JSZip.loadAsync(bytes);
      const entries=Object.keys(zip.files);
      if(entries.length>2000 || entries.some(n=>/vbaProject|\.exe$/i.test(n))) throw new Error("unsupported archive");
      const doc=zip.file("word/document.xml");
      if(!doc) throw new Error("missing document");
      // Stream decompression with a hard cap; never expand a ZIP onto disk.
      const xml=await new Promise<string>((resolve,reject)=>{
        const chunks:Buffer[]=[];let size=0;
        const stream=doc.nodeStream() as Readable;
        stream.on("data",(chunk:Buffer)=>{size+=chunk.length;if(size>8*1024*1024){stream.destroy(new Error("document too large"));return;}chunks.push(chunk);});
        stream.on("error",reject);stream.on("end",()=>resolve(Buffer.concat(chunks).toString("utf8")));
      });
      if(/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("unsupported XML");
      const {JSDOM}=await import("jsdom");
      const dom=new JSDOM(xml,{contentType:"text/xml"});
      try{text=Array.from(dom.window.document.getElementsByTagName("w:p")).map(p=>p.textContent||"").join("\n");}
      finally{dom.window.close();}
    }
    text=text.replace(/\0/g,"");
    // pdftotext's form feeds represent physical pages, including blank pages.
    // Trimming PDF whitespace would silently shift page numbers on blank covers.
    if(extension!=="pdf") text=text.trim();
    return {text:text.slice(0,MAX_TEXT_CHARS),status:!text.trim()?"no_text":text.length>MAX_TEXT_CHARS?"partial":"indexed",
      ...(extension==="pdf"?{layoutVersion:1}:{})};
  }catch{return {text:"",status:"failed"};}
}
