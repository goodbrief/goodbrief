import { validatePronunciations } from "./validate.js";
import type { Pronunciation } from "../recapAudio/config.js";
import { defaultEditions } from "./defaults.js";
import type { Pool } from "pg";
import { widgetSelectionForEdit } from "./widgetSelection.js";
import { moduleTypeCatalog } from "./registry.js";
import { RecapStore, write, editionInput, moduleInput, conflict } from "./store.js";
import { invalid, type Actor, type EditionInput, type ModuleInput, type RecapEdition, type RecapModule, type InputBinding, type WidgetConfig, type ImageSelector } from "./types.js";

export const listModuleTypes=moduleTypeCatalog;
async function ensureEditions(store: RecapStore) {
  const existing = await store.editions();
  if (existing.length) return existing;
  for (const plan of defaultEditions()) {
    const edition = await insertEdition(store, plan.edition, "migration");
    for (const m of plan.modules) await insertModule(store, edition.id, m, "migration");
  }
  return store.editions();
}
export async function listEditions(uid: string) {
  const editions = await new RecapStore(uid).editions();
  if (editions.length) return editions;
  return write(uid, "migration", ensureEditions);
}
export const getEdition=(uid:string,id:string)=>new RecapStore(uid).edition(id);
export const getModule=(uid:string,id:string)=>new RecapStore(uid).module(id);
export async function listModules(uid:string,editionId:string) {
  const store=new RecapStore(uid);
  return store.modules((await store.edition(editionId)).id);
}
export async function insertEdition(store:RecapStore,input:unknown,actor:Actor) {
  const row=await store.saveEdition(input);
  await store.audit(row.id,null,"create_edition",null,row,actor);
  return row;
}
export const createEdition = (uid: string, input: EditionInput, actor: Actor) => write(uid, actor, async store => {
  await ensureEditions(store);
  return insertEdition(store, input, actor);
});
function expectVersion(actual:number,expected:number){
  if(!Number.isInteger(expected)||expected<1)invalid("A positive expected version is required");
  if(actual!==expected)conflict();
}
function checkPatch(patch:unknown) {
  if(!patch||typeof patch!=="object"||Array.isArray(patch)||!Object.keys(patch).length) invalid("Expected a nonempty settings patch");
}
export function updateEdition(uid:string,id:string,patch:Partial<EditionInput>,expectedVersion:number,actor:Actor){
  return write(uid,actor,async s=>{
    const before=await s.edition(id);
    expectVersion(before.version,expectedVersion);
    checkPatch(patch);
    const after=await s.saveEdition({...editionInput(before),...patch},before.id);
    await s.audit(after.id,null,"update_edition",before,after,actor);
    return after;
  });
}
export function deleteEdition(uid:string,id:string,actor:Actor){
  return write(uid,actor,async s=>{
    const edition=await s.edition(id), modules=await s.modules(edition.id);
    await s.remove(edition.id,false);
    return s.audit(edition.id,null,"delete_edition",{edition,modules},null,actor);
  });
}
export async function insertModule(s:RecapStore,editionId:string,input:ModuleInput,actor:Actor) {
  const modules=await s.modules(editionId);
  const row=await s.saveModule(editionId,{position:(modules.at(-1)?.position??-1)+1,...widgetSelectionForEdit(input)});
  await s.audit(editionId,row.id,"create_module",null,row,actor);
  return row;
}
export const createModule=(uid:string,editionId:string,input:ModuleInput,actor:Actor)=>write(uid,actor,async s=>insertModule(s,(await s.edition(editionId)).id,input,actor));
async function patchModule(s:RecapStore,id:string,patch:Partial<ModuleInput>,actor:Actor,expected?:{version:number}){
  const before=await s.module(id);
  if(expected)expectVersion(before.version,expected.version);
  checkPatch(patch);
  const after=await s.saveModule(before.edition_id,{...moduleInput(before),...widgetSelectionForEdit(patch,before)},id);
  await s.audit(before.edition_id,id,"update_module",before,after,actor);
  return after;
}
export function updateModule(uid: string, id: string, patch: Partial<ModuleInput>, expectedVersion: number, actor: Actor, pool?: Pool) {
  return write(uid, actor, store => patchModule(store, id, patch, actor, { version: expectedVersion }), pool);
}
const setField=(uid:string,id:string,patch:Partial<ModuleInput>,actor:Actor)=>write(uid,actor,s=>patchModule(s,id,patch,actor));
export const setModuleEnabled=(uid:string,id:string,enabled:boolean,actor:Actor)=>setField(uid,id,{enabled},actor);
export const bindInputs=(uid:string,id:string,inputs:InputBinding,actor:Actor)=>setField(uid,id,{inputs},actor);
export const setPromptSnippet=(uid:string,id:string,prompt_snippet:string|null,actor:Actor)=>setField(uid,id,{prompt_snippet},actor);
export const setImageSelector=(uid:string,id:string,image_selector:ImageSelector,actor:Actor)=>setField(uid,id,{image_selector},actor);
export const setWidgetConfig=(uid:string,id:string,widget_config:WidgetConfig,actor:Actor)=>setField(uid,id,{widget_config},actor);
export function deleteModule(uid:string,id:string,actor:Actor){
  return write(uid,actor,async s=>{
    const before=await s.module(id);
    await s.remove(id,true);
    return s.audit(before.edition_id,id,"delete_module",before,null,actor);
  });
}
async function applyOrder(s:RecapStore,id:string,ids:string[]){
  const before=await s.modules(id);
  const byId=new Map(before.map(m=>[m.id,m]));
  if(!Array.isArray(ids)||ids.length!==before.length||new Set(ids).size!==ids.length||ids.some(i=>!byId.has(i)))invalid("Order must contain every module exactly once");
  const after:RecapModule[]=[];
  for(const [position,moduleId] of ids.entries()){
    const row=byId.get(moduleId);
    after.push(row.position===position?row:await s.saveModule(id,{...moduleInput(row),position},row.id));
  }
  return {before:before.map(m=>m.id),after};
}
export function reorderModules(uid:string,editionId:string,orderedIds:string[],actor:Actor){
  return write(uid,actor,async s=>{
    const {id}=await s.edition(editionId);
    const {before,after}=await applyOrder(s,id,orderedIds);
    await s.audit(id,null,"reorder",before,orderedIds,actor);
    return after;
  });
}
export const getDictionary = (uid: string) => new RecapStore(uid).dictionary();
export function updateDictionary(
  uid: string,
  input: { entries: Pronunciation[]; expected_version: number },
  actor: Actor,
) {
  if (Object.keys(input).some((k) => k !== "entries" && k !== "expected_version")) {
    invalid("Invalid dictionary fields");
  }
  validatePronunciations(input.entries);
  return write(uid, actor, async (s) => {
    const before = await s.dictionary();
    expectVersion(before.version, input.expected_version);
    const saved = await s.saveDictionary(input.entries);
    const after = { entries: saved, version: before.version + 1 };
    await s.audit(null, null, "dictionary", before, after, actor);
    return after;
  });
}
export const listRevisions=(uid:string,options:{dictionary?:boolean;editionId?:string;moduleId?:string;cursor?:string}={})=>new RecapStore(uid).revisions(options);
export function rollback(uid:string,revisionId:string,actor:Actor){
  return write(uid,actor,async s=>{
    const r=await s.revision(revisionId);
    // The action suffix preserves the shape for a subsequent undo of this undo.
    const action=r.action.replace(/^rollback_/,"");
    let before:unknown,after:unknown;
    if (action === "dictionary") {
      const current = await s.dictionary();
      const { entries } = r.before as typeof current;
      validatePronunciations(entries);
      const restored = await s.saveDictionary(entries);
      before = current;
      after = { entries: restored, version: current.version + 1 };
    } else if (action === "reorder") {
      const result=await applyOrder(s,r.edition_id,r.before as string[]);
      before=result.before;after=result.after.map(m=>m.id);
    }else if(r.module_id){
      await s.edition(r.edition_id);
      const target=r.before as RecapModule|null;
      const current=(await s.modules(r.edition_id)).find(m=>m.id===r.module_id);
      before=current??null;
      if(target) after=await s.saveModule(r.edition_id,moduleInput(target),r.module_id,current?undefined:target.version+1);
      else {if(!current)conflict();await s.remove(r.module_id,true);after=null;}
    }else{
      type Bundle={edition:RecapEdition;modules:RecapModule[]};
      const target=r.before as RecapEdition|Bundle|null;
      const current=(await s.editions()).find(e=>e.id===r.edition_id);
      if(!target){
        if(!current)conflict();
        before={edition:current,modules:await s.modules(current.id)};
        await s.remove(current.id,false);after=null;
      }else if("edition" in target){
        if(current)conflict();
        before=null;
        const edition=await s.saveEdition(editionInput(target.edition),r.edition_id,target.edition.version+1);
        const modules=[];
        for(const m of target.modules)modules.push(await s.saveModule(edition.id,moduleInput(m),m.id,m.version+1));
        after={edition,modules};
      }else{
        before=current??null;
        after=await s.saveEdition(editionInput(target),r.edition_id,current?undefined:target.version+1);
      }
    }
    return s.audit(r.edition_id,r.module_id,"rollback_"+action,before,after,actor);
  });
}
export { previewEdition } from "./preview.js";
