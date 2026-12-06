import type { QueryResultRow } from "pg";
import { getPool } from "./db.js";
import type { PoolClient } from "pg";

// A client timeout alone does not cancel PostgreSQL work. Use a server-side
// deadline and READ ONLY transaction, shared by MCP and UI list readers.
const QUERY_MS=12000;
const ACQUIRE_MS=5000;
export class ReadBudgetError extends Error {
  constructor(readonly kind:"busy"|"timeout") {
    super(kind==="busy" ? "Read database busy; retry shortly" : "Read exceeded the database time budget. Please retry.");
    this.name="ReadBudgetError";
  }
}
export class ReadAbortedError extends Error {
  constructor() { super("Read cancelled"); this.name="AbortError"; }
}
export async function acquireBoundedClient(signal?:AbortSignal):Promise<PoolClient> {
  if(signal?.aborted) throw new ReadAbortedError();
  let expired=false;
  let timer:ReturnType<typeof setTimeout>;
  let onAbort:()=>void=()=>{};
  const pending=getPool().connect();
  try {
    return await Promise.race([pending.then(client=>{
      if(expired){client.release();throw new ReadBudgetError("busy");}
      return client;
    }),new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>{expired=true;reject(new ReadBudgetError("busy"));},ACQUIRE_MS);
      onAbort=()=>{expired=true;reject(new ReadAbortedError());};
      signal?.addEventListener('abort',onAbort,{once:true});
      if(signal?.aborted) onAbort();
    })]);
  } finally {clearTimeout(timer!);signal?.removeEventListener('abort',onAbort);}
}
export async function boundedRead<T>(work: (client: PoolClient) => Promise<T>,
  { budget = "interactive", snapshot = false }: { budget?: "interactive" | "background"; snapshot?: boolean } = {}): Promise<T> {
  const client=await acquireBoundedClient();
  let discard=false;
  try {
    await client.query(snapshot ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN READ ONLY");
    await client.query(`SET LOCAL statement_timeout='${budget==='background'?30000:QUERY_MS}ms'`);
    const result=await work(client);
    await client.query("COMMIT");
    return result;
  } catch(error:unknown) {
    try {await client.query("ROLLBACK");} catch {discard=true;}
    if((error as { code?: string })?.code==="57014") throw new ReadBudgetError("timeout");
    throw error;
  } finally {client.release(discard);}
}
export async function queryRows<T=QueryResultRow>(sql:string,params:unknown[]=[],budget:'interactive'|'background'='interactive'):Promise<T[]> {
  return boundedRead(async client => (await client.query(sql, params)).rows as T[], { budget });
}
export async function queryOne<T=QueryResultRow>(sql:string,params:unknown[]=[]):Promise<T|null> {
  return (await queryRows<T>(sql,params))[0]??null;
}
