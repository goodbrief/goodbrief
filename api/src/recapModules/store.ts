import { defaultAudio, defaultDictionary, type Pronunciation } from "../recapAudio/config.js";
import type { Pool, PoolClient } from "pg";
import { getPool } from "../lib/db.js";
import { checkActor, checkId, validateEdition, validateModule } from "./validate.js";
import { limits } from "./registry.js";
import { invalid, RecapModuleError, type Actor, type RecapEdition, type RecapModule, type Revision, type InputBinding } from "./types.js";

const editionFields=["key","label","enabled","schedule","email_enabled","period_mode","deduplicate","model","audio"] as const;
const moduleFields=["key","title","emoji","kind","renderer","enabled","position","placement","inputs","prompt_snippet","always_include","image_selector","widget_config","custom_ref"] as const;
type Db = Pick<PoolClient,"query"> | Pick<Pool,"query">;
export function notFound():never {throw new RecapModuleError("not_found","Recap resource not found");}
export function conflict():never {throw new RecapModuleError("conflict","Recap settings have changed");}
export function capacity():never {throw new RecapModuleError("limit","Recap configuration limit reached");}
export function editionInput(row:RecapEdition) {
  const edition=withAudio(row);
  return Object.fromEntries(editionFields.map(k=>[k,edition[k]]));
}
export const moduleInput=(row:RecapModule)=>Object.fromEntries(moduleFields.map(k=>[k,row[k]]));
function withAudio(row:RecapEdition) {
  return {...row, audio:row.audio ?? defaultAudio(row.key,row.label,row.schedule)};
}
const editionColumns=["id","version","created_at","updated_at",...editionFields].join(",");
const moduleColumns=["id","edition_id","version","updated_at",...moduleFields].join(",");
const revisionColumns="id,edition_id,module_id,action,before,after,actor,created_at";

export class RecapStore {
  constructor(readonly uid:string,readonly db:Db=getPool()) {if(!uid)invalid("Owner required");}
  async editions():Promise<RecapEdition[]> {
    return (await this.db.query(`SELECT ${editionColumns} FROM recap_editions WHERE user_id=$1 ORDER BY key`,[this.uid])).rows.map(withAudio);
  }
  async edition(key:string):Promise<RecapEdition>{
    if(typeof key!=="string"||key.length>80)invalid("Invalid edition identifier");
    // Use the UUID index for ids and the owner/key index for slugs.
    const column=/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(key)?"id":"key";
    if(column==="id")checkId(key);
    return withAudio((await this.db.query(`SELECT ${editionColumns} FROM recap_editions WHERE user_id=$1 AND ${column}=$2`,[this.uid,key])).rows[0]??notFound());
  }
  async modules(id:string):Promise<RecapModule[]> {
    checkId(id);
    return (await this.db.query(`SELECT ${moduleColumns} FROM recap_modules WHERE user_id=$1 AND edition_id=$2 ORDER BY position,id`,[this.uid,id])).rows;
  }
  async module(id:string):Promise<RecapModule> {
    checkId(id);
    return (await this.db.query(`SELECT ${moduleColumns} FROM recap_modules WHERE user_id=$1 AND id=$2`,[this.uid,id])).rows[0]??notFound();
  }
  async ownedInputs(binding:InputBinding) {
    const ids=[...new Set([...(binding.sources.feed_ids??[]),...(binding.sources.exclude_feed_ids??[])].map(id=>id.toLowerCase()))];
    if(!ids.length)return;
    const {rowCount}=await this.db.query("SELECT id FROM feeds WHERE user_id=$1 AND id=ANY($2::uuid[]) FOR KEY SHARE",[this.uid,ids]);
    if(rowCount!==ids.length)invalid("Input sources must belong to the edition owner");
  }
  async saveEdition(input:unknown, id?:string, restoreVersion?:number):Promise<RecapEdition>{
    const values=validateEdition(input);
    return this.save("recap_editions",editionFields,editionColumns,values,id,restoreVersion);
  }
  async saveModule(editionId:string,input:unknown,id?:string,restoreVersion?:number):Promise<RecapModule>{
    const values=validateModule(input);
    await this.ownedInputs(values.inputs);
    return this.save("recap_modules",moduleFields,moduleColumns,values,id,restoreVersion,editionId);
  }
  private async save(table:"recap_modules"|"recap_editions",fields:readonly string[],columns:string,values:object,id?:string,restoreVersion?:number,editionId?:string) {
    const args:unknown[]=[this.uid,...fields.map(k=>values[k])];
    const params=fields.map((_,i)=>"$"+(i+2));
    if(id && !restoreVersion){
      args.push(id);
      const assignments=fields.map((k,i)=>k+"="+params[i]);
      return (await this.db.query(`UPDATE ${table} SET ${assignments},version=version+1,updated_at=now() WHERE user_id=$1 AND id=$${args.length} RETURNING ${columns}`,args)).rows[0]??notFound();
    }
    const count=await this.db.query(`SELECT count(*)::int AS n FROM ${table} WHERE user_id=$1${editionId?" AND edition_id=$2":""}`,editionId?[this.uid,editionId]:[this.uid]);
    if(count.rows[0].n>=(editionId?limits.modules:limits.editions))capacity();
    const keys=["user_id",...fields];
    if(editionId){keys.push("edition_id");args.push(editionId);}
    if(id){keys.push("id","version");args.push(id,restoreVersion);}
    return (await this.db.query(`INSERT INTO ${table} (${keys}) VALUES (${args.map((_,i)=>"$"+(i+1))}) RETURNING ${columns}`,args)).rows[0];
  }
  async remove(id:string,module:boolean) {
    if (!module && (await this.editions()).length === 1)
      invalid("Disable the final edition to pause all scheduled recaps.");
    await this.db.query(`DELETE FROM ${module?"recap_modules":"recap_editions"} WHERE user_id=$1 AND id=$2`,[this.uid,id]);
  }
  async audit(editionId:string|null,moduleId:string|null,action:string,before:unknown,after:unknown,actor:Actor) {
    return (await this.db.query(`INSERT INTO recap_module_revisions (user_id,edition_id,module_id,action,before,after,actor) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${revisionColumns}`,
      [this.uid,editionId,moduleId,action,JSON.stringify(before),JSON.stringify(after),actor])).rows[0] as Revision;
  }
  async dictionary():Promise<{version:number;entries:Pronunciation[]}> {
    // The latest owner-wide revision is the dictionary. Profile locking serializes writes.
    const {rows}=await this.db.query(`SELECT after FROM recap_module_revisions
      WHERE user_id=$1 AND edition_id IS NULL ORDER BY (after->>'version')::int DESC LIMIT 1`,[this.uid]);
    return rows[0]?.after ?? {version:1,entries:defaultDictionary};
  }
  async revision(id:string):Promise<Revision> {
    checkId(id);
    return (await this.db.query(`SELECT ${revisionColumns} FROM recap_module_revisions WHERE user_id=$1 AND id=$2`,[this.uid,id])).rows[0]??notFound();
  }
  async revisions(options:{dictionary?:boolean;editionId?:string;moduleId?:string;cursor?:string}){
    const args:unknown[]=[this.uid],conditions=["user_id=$1"];
    if(options.dictionary)conditions.push("edition_id IS NULL");
    for(const [column,id] of [["edition_id",options.editionId],["module_id",options.moduleId]]){
      if(id){checkId(id);args.push(id);conditions.push(`${column}=$${args.length}`);}
    }
    if(options.cursor){
      await this.revision(options.cursor);
      args.push(options.cursor);
      conditions.push(`(created_at,id)<(SELECT created_at,id FROM recap_module_revisions WHERE user_id=$1 AND id=$${args.length})`);
    }
    const rows=(await this.db.query(`SELECT ${revisionColumns} FROM recap_module_revisions WHERE ${conditions.join(" AND ")} ORDER BY created_at DESC,id DESC LIMIT 26`,args)).rows as Revision[];
    return {revisions:rows.slice(0,25),next_cursor:rows.length>25?rows[24].id:null};
  }
}
// Serialize bounded writes for one owner, including capacity checks, audit and
// child restoration. Read-only generation never holds this lock during a model call.
export async function write<T>(uid: string, actor: Actor, run: (store: RecapStore) => Promise<T>, pool = getPool()): Promise<T> {
  checkActor(actor);
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    if(!(await client.query("SELECT user_id FROM profiles WHERE user_id=$1 FOR UPDATE",[uid])).rowCount)notFound();
    const result=await run(new RecapStore(uid,client));
    await client.query("COMMIT");
    return result;
  } catch(error){
    await client.query("ROLLBACK");
    if(error?.code==="23505")conflict();
    throw error;
  } finally {client.release();}
}
