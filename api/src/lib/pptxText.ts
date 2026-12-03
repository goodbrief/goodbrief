import { c0Controls } from "./controlCharacters.js";
import JSZip from "jszip";
import { inertDom } from "./inertDom.js";
import { posix } from "node:path";
import type { Readable } from "node:stream";
const unsafeTargetChars = new RegExp(String.raw`[${c0Controls}\\%?#:]`);


export const PPTX_MIME="application/vnd.openxmlformats-officedocument.presentationml.presentation";
const MAX_XML_BYTES=2*1024*1024,MAX_TOTAL_XML_BYTES=16*1024*1024;
const MAX_SLIDES=1000,MAX_TEXT=1_000_000;

/** Read only presentation XML, slide text/tables and speaker notes. No archive
 * expansion, external relationships, scripts, embedded objects or rendering.
 * ZIP entry count, cumulative decompression, XML size, slides, time and output
 * are bounded independently; huge media entries are never decompressed. */
export async function extractPptxText(bytes:Buffer):Promise<{text:string;status:"indexed"|"partial"|"no_text";layoutVersion:1}> {
  const deadline=Date.now()+20_000;
  // Bound central-directory allocations BEFORE JSZip creates entry objects.
  // ZIP64/multi-disk packages are unnecessary for the 100 MiB upload budget.
  let end=-1;
  for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--) {
    if(bytes.readUInt32LE(i)===0x06054b50 && i+22+bytes.readUInt16LE(i+20)===bytes.length){end=i;break;}
  }
  if(end<0 || bytes.readUInt16LE(end+4)!==0 || bytes.readUInt16LE(end+6)!==0 ||
    bytes.readUInt16LE(end+8)!==bytes.readUInt16LE(end+10) || bytes.readUInt16LE(end+10)>10000 ||
    bytes.readUInt32LE(end+12)+bytes.readUInt32LE(end+16)!==end)throw new Error("Unsupported presentation ZIP directory");
  let cursor=bytes.readUInt32LE(end+16),count=0;
  const names=new Set<string>();
  while(cursor<end) {
    if(++count>10000||cursor+46>end||bytes.readUInt32LE(cursor)!==0x02014b50 || (bytes.readUInt16LE(cursor+8)&1))throw new Error("Invalid presentation ZIP directory");
    const nameLength=bytes.readUInt16LE(cursor+28);
    const next=cursor+46+nameLength+bytes.readUInt16LE(cursor+30)+bytes.readUInt16LE(cursor+32);
    if(next>end)throw new Error("Invalid presentation ZIP entry");
    const name=bytes.subarray(cursor+46,cursor+46+nameLength).toString("utf8");
    if(names.has(name)||name.startsWith("/")||name.includes("\\")||name.split("/").includes(".."))throw new Error("Ambiguous presentation ZIP path");
    names.add(name);cursor=next;
  }
  if(cursor!==end||count!==bytes.readUInt16LE(end+10))throw new Error("Invalid presentation ZIP count");
  const zip=await JSZip.loadAsync(bytes);
  const entries=Object.keys(zip.files);
  if(entries.length>10000 || entries.some(n=>/vbaProject|\.exe$|\.dll$|\.bin$/i.test(n)))throw new Error("Unsupported presentation archive");
  let total=0;
  function checkTime(){if(Date.now()>deadline)throw new Error("Presentation extraction deadline");}
  async function xml<T>(path:string,read:(doc:Document)=>T):Promise<T> {
    checkTime();
    const entry=zip.file(path);
    if(!entry)throw new Error("Missing presentation part");
    const source=await new Promise<string>((resolve,reject)=>{
      const stream=entry.nodeStream() as Readable;
      const chunks:Buffer[]=[];let size=0;
      const timer=setTimeout(()=>stream.destroy(new Error("Presentation extraction deadline")),Math.max(1,deadline-Date.now()));
      stream.on("data",(chunk:Buffer)=>{
        size+=chunk.length;total+=chunk.length;
        if(size>MAX_XML_BYTES||total>MAX_TOTAL_XML_BYTES||Date.now()>deadline){stream.destroy(new Error("Presentation XML limit"));return;}
        chunks.push(chunk);
      });
      stream.on("error",reject);stream.on("close",()=>clearTimeout(timer));
      stream.on("end",()=>{clearTimeout(timer);resolve(Buffer.concat(chunks).toString("utf8"));});
    });
    if(/<!DOCTYPE|<!ENTITY/i.test(source))throw new Error("Unsupported presentation XML");
    const JSDOM=inertDom();
    const dom=new JSDOM(source,{contentType:"text/xml"});
    try {checkTime();return read(dom.window.document);}finally{dom.window.close();}
  }
  const elements=(doc:Document|Element,name:string)=>Array.from(doc.getElementsByTagNameNS("*",name));
  type Rel={target:string;type:string;external:boolean};
  async function relations(part:string):Promise<Map<string,Rel>> {
    const path=posix.join(posix.dirname(part),"_rels",posix.basename(part)+".rels");
    if(!zip.file(path))return new Map();
    return xml(path,doc=>{
      const result=new Map<string,Rel>();
      for(const r of elements(doc,"Relationship")) {
        const id=r.getAttribute("Id")||"";
        if(!id||result.has(id))throw new Error("Invalid presentation relationships");
        result.set(id,{target:r.getAttribute("Target")||"",type:r.getAttribute("Type")||"",external:r.getAttribute("TargetMode")==="External"});
      }
      return result;
    });
  }
  function target(part:string,rel:Rel|undefined,kind:"slide"|"notesSlide"):string {
    if(!rel||rel.external||!rel.type.endsWith("/"+kind)||unsafeTargetChars.test(rel.target))throw new Error("Unsupported presentation relationship");
    const path=rel.target.startsWith("/")?posix.normalize(rel.target.slice(1)):posix.join(posix.dirname(part),rel.target);
    const prefix=kind==="slide"?"ppt/slides/":"ppt/notesSlides/";
    if(!path.startsWith(prefix)||!path.endsWith(".xml"))throw new Error("Invalid presentation part");
    return path;
  }
  await xml("[Content_Types].xml",doc=>{
    const types=elements(doc,"Override");
    if(!types.some(e=>e.getAttribute("PartName")==="/ppt/presentation.xml" && e.getAttribute("ContentType")===PPTX_MIME+".main+xml") ||
      [...types,...elements(doc,"Default")].some(e=>/macroEnabled|vbaProject/i.test(e.getAttribute("ContentType")||"")))throw new Error("Not a macro-free PPTX");
  });
  const ids=await xml("ppt/presentation.xml",doc=>{
    if(doc.documentElement.localName!=="presentation")throw new Error("Not a presentation");
    return elements(doc,"sldId").map(e=>Array.from(e.attributes).find(a=>a.localName==="id"&&a.namespaceURI?.endsWith("/relationships"))?.value||"");
  });
  if(ids.length>MAX_SLIDES||new Set(ids).size!==ids.length||ids.some(id=>!id))throw new Error("Invalid slide list");
  const rels=await relations("ppt/presentation.xml");
  function paragraphs(root:Document|Element):string {
    return elements(root,"p").map(p=>Array.from(p.getElementsByTagNameNS("*","*")).map(n=>n.localName==="t"?n.textContent||"":n.localName==="br"?"\n":n.localName==="tab"?"\t":"").join("")).filter(Boolean).join("\n");
  }
  const slides:string[]=[];let chars=0,hasText=false;
  for(let i=0;i<ids.length;i++) {
    const part=target("ppt/presentation.xml",rels.get(ids[i]),"slide");
    const body=await xml(part,doc=>paragraphs(doc));
    const slideRels=await relations(part);
    const noteRels=[...slideRels.values()].filter(r=>r.type.endsWith("/notesSlide"));
    if(noteRels.length>1)throw new Error("Ambiguous slide notes");
    const notes=noteRels.length?await xml(target(part,noteRels[0],"notesSlide"),doc=>{
      // Exclude the slide thumbnail, auto-number, dates and header/footer.
      return elements(doc,"sp").filter(sp=>!elements(sp,"ph").some(ph=>["sldImg","sldNum","dt","hdr","ftr"].includes(ph.getAttribute("type")||""))).map(paragraphs).filter(Boolean).join("\n");
    }):"";
    hasText ||= !!(body.trim()||notes.trim());
    const slide=`Slide ${i+1}\n${body}${notes?"\n\nSpeaker notes\n"+notes:""}`.replace(/\0|\f/g,"");
    slides.push(slide);chars+=slide.length+(i?1:0);
    if(chars>MAX_TEXT)return {text:slides.join("\f").slice(0,MAX_TEXT),status:"partial",layoutVersion:1};
  }
  return {text:hasText?slides.join("\f"):"",status:hasText?"indexed":"no_text",layoutVersion:1};
}
