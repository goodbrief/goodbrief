import { parseRecapAttachmentPath } from "../lib/recapAttachmentPath.js";
import { inertDom } from "../lib/inertDom.js";
import { imageApiOrigin } from "../lib/publicOrigins.js";
import { cacheImageViaDirectFetch } from "../lib/imageCache.js";
import { suppliedXPhotos, type RecapPhoto, type RecapVisuals } from "../lib/recapImages.js";
import { readField, evaluatePredicate, allowedRecordPath } from "./predicate.js";
import { renderTemplate } from "./template.js";
import type { ImageSelector, RecapItem } from "./types.js";

interface CandidatePhoto extends RecapPhoto {width?:number;height?:number}
function fromContent(item:RecapItem):CandidatePhoto[] {
  const dom=new (inertDom())(String(item.content??"").slice(0,1_000_000));
  try{
    return Array.from(dom.window.document.querySelectorAll("img")).slice(0,256).map(img=>({
      url:img.getAttribute("src")??"",alt:img.getAttribute("alt")??"",caption:img.closest("figure")?.querySelector("figcaption")?.textContent||img.getAttribute("alt")||"",
      width:Number(img.getAttribute("width"))||undefined,height:Number(img.getAttribute("height"))||undefined,portrait:img.getAttribute("data-portrait")==="1"||undefined,
    }));
  }finally{dom.window.close();}
}
function photos(selector:ImageSelector,item:RecapItem,source:ImageSelector["from"][number]):CandidatePhoto[] {
  switch(source){
    case "content_images":return fromContent(item);
    case "supplied_photo_urls":return suppliedXPhotos(String(item.content??"").slice(0,1000000),item.title??"");
    case "article_image":return [{url:item.image_url}];
    case "og_image":{
      if(typeof item.og_image==="string")return [{url:item.og_image}];
      const dom=new (inertDom())(String(item.content??"").slice(0,1_000_000));
      try{
        const url=dom.window.document.querySelector('meta[property="og:image"]')?.getAttribute("content");
        return url?[{url}]:[];
      }finally{dom.window.close();}
    }
    case "attachments":
      return Array.isArray(item.attachments) ? item.attachments.filter(a => typeof a?.url === "string" && parseRecapAttachmentPath(a.url)) : [];
    case "record_field":{
      if(!allowedRecordPath(selector.record_field))return [];
      const value=readField(item.record??{},selector.record_field);
      return (Array.isArray(value)?value:[value]).slice(0,256).filter(v=>typeof v==="string").map(url=>({url}));
    }
  }
}
export function selectImages(selector:ImageSelector,items:RecapItem[], html=true) {
  const seen=new Set<string>(),result=new Map<string,RecapPhoto[]>();
  let total=0;
  for(const item of items) {
    if(total>=selector.max_total)break;
    const selected:RecapPhoto[]=[];
    let index=0;
    for(const source of selector.from) {
      for(const photo of photos(selector,item,source)) {
        const position=index++;
        if(!photo.url || photo.url.length>2048)continue;
        let url:URL;
        try{url=source==="attachments" ? new URL(photo.url,imageApiOrigin()) : new URL(photo.url);}catch{continue;}
        if(!["https:","http:"].includes(url.protocol)||url.username||url.password||url.hash||
          selector.host_allow&&!selector.host_allow.includes(url.hostname)||selector.dedupe==="url"&&seen.has(url.href))continue;
        if(selector.filter&&!evaluatePredicate(selector.filter,{...photo,url:url.href,index:position}))continue;
        const caption=selector.caption_template?renderTemplate(selector.caption_template,[{...photo,title:item.title,source:item.feed_title}],true,html):photo.caption;
        selected.push({url:source==="attachments"?photo.url:url.href,caption,alt:photo.alt||item.title,portrait:photo.portrait??(photo.height&&photo.width?photo.height>photo.width:undefined)});
        seen.add(url.href);total++;
        if(selected.length>=selector.max_per_item||total>=selector.max_total)break;
      }
      if(selected.length>=selector.max_per_item||total>=selector.max_total)break;
    }
    if(selected.length)result.set(item.id,selected);
  }
  return result;
}
export async function cachedVisuals(selector:ImageSelector,items:RecapItem[],cache=cacheImageViaDirectFetch) {
  const results=new Map<string,RecapVisuals>();
  let warning: string | undefined;
  for(const [id,selected] of selectImages(selector,items,false)){
    const photos:RecapPhoto[]=[];
    for(const photo of selected){
      if (parseRecapAttachmentPath(photo.url)) {
        photos.push(photo);
        continue;
      }
      const url=new URL(photo.url);
      try{
        const cached=/^\/api\/storage\/cached-image\/[a-f0-9]{40}\.(jpg|jpeg|webp|png|gif)$/.test(url.pathname)&&!url.search&&url.origin===imageApiOrigin();
        photos.push({...photo,url:cached?photo.url:await cache(photo.url)});
      } catch {
        warning = "Some images unavailable";
      }
    }
    if(photos.length)results.set(id,{imageUrl:photos[0].url,imageUrls:photos.map(p=>p.url),...(selector.mode==="gallery"?{gallery:photos}:{})});
  }
  return { visuals: results, warning };
}
