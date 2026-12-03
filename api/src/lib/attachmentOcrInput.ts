import { nonWhitespaceControls } from "./controlCharacters.js";
import { openPdf } from "./pdfWorker.js";
import { articleAttachmentBucket } from "./articleAttachmentStorage.js";
import { MAX_ATTACHMENT_BYTES, validateAttachment } from "./articleAttachments.js";
const invalidTextChars = new RegExp(String.raw`[${nonWhitespaceControls}\ufffd]`, "g");


export const OCR_MAX_PAGES = 200;
export const OCR_MAX_IMAGE_BYTES = 12 * 1024 * 1024;
export const OCR_MAX_TEXT = 1_000_000;
export const supportsOcr = (mime:string) => ["application/pdf","image/png","image/jpeg","image/webp"].includes(mime);
export class OcrInputError extends Error {}

export function pdfPageCount(info:string):number {
  const count=Number(info.match(/^Pages:\s+(\d+)/m)?.[1]);
  if(!Number.isSafeInteger(count)||count<1||count>OCR_MAX_PAGES)
    throw new OcrInputError(`OCR supports PDFs up to ${OCR_MAX_PAGES} pages. Split this PDF to OCR it; the original upload is unchanged.`);
  return count;
}
export function pdfTextPages(text:string,count:number):string[] {
  // Preserve physical blank pages. Never trim the whole document or shift pages.
  const pages=text.replace(/\0/g,"").split("\f");
  return Array.from({length:count},(_,i)=>pages[i]||"");
}
/** Conservative page-level heuristic, not a claim of complete visual coverage.
 * A page number or short running header must not suppress OCR of a scan. */
export const hasTextLayer = (text:string) => {
  const visible=text.replace(/\s/g,"");
  const bad=(visible.match(invalidTextChars)||[]).length;
  return (text.match(/[\p{L}\p{N}]/gu)||[]).length>=200 && bad/Math.max(1,visible.length)<0.01;
};

/** Bounded private download; never expose a GCS URL to an external model. */
async function download(path:string):Promise<Buffer> {
  return new Promise((resolve,reject)=>{
    const stream=articleAttachmentBucket().file(path).createReadStream();
    const chunks:Buffer[]=[];let size=0;
    const timer=setTimeout(()=>stream.destroy(new Error("Attachment download timed out")),20000);
    stream.on("data",(chunk:Buffer)=>{size+=chunk.length;if(size>MAX_ATTACHMENT_BYTES)stream.destroy(new OcrInputError("The attachment exceeds the upload limit."));else chunks.push(chunk);});
    stream.once("error",e=>{clearTimeout(timer);reject(e);});
    stream.once("end",()=>{clearTimeout(timer);resolve(Buffer.concat(chunks));});
  });
}

export async function openOcrInput(file:{storage_path:string;file_name:string;mime_type:string}) {
  const bytes=await download(file.storage_path);
  validateAttachment(file.file_name,bytes);
  if(file.mime_type!=="application/pdf") {
    if(bytes.length>OCR_MAX_IMAGE_BYTES) throw new OcrInputError("OCR images must be at most 12 MB. Resize the image and upload it again; the original file remains attached.");
    return {count:1,textPages:[""],image:async(_page:number)=>({mimeType:file.mime_type,dataBase64:bytes.toString("base64"),filename:"page"}),close:async()=>{}};
  }
  const pdf = await openPdf(bytes);
  const close = pdf.close;
  try {
    const inspection = await pdf.inspect();
    const count = pdfPageCount(`Pages: ${inspection.pageCount}`);
    const textPages = pdfTextPages(inspection.text, count);
    return {count,textPages,close,image:async(page:number)=>{
      if(!Number.isInteger(page)||page<1||page>count) throw new OcrInputError("Invalid PDF page.");
      const raster = await pdf.binary("render", page);
      if(raster.length>OCR_MAX_IMAGE_BYTES) throw new OcrInputError("The rendered page is too large for OCR.");
      return {mimeType:"image/jpeg",dataBase64:raster.toString("base64"),filename:`page-${page}.jpg`};
    }};
  }catch(e){await close();throw e;}
}
