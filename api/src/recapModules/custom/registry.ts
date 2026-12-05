import { runInNewContext } from "node:vm";
import { adapters } from "../../adapters/registered.js";
import { invalid, type CustomRecapModule, type PoolItem } from "../types.js";

export const customModules: readonly CustomRecapModule[] = adapters.flatMap(a => a.recapModules ?? []);
export function customModuleTypes() {
  return customModules.map(({render: _render, ...metadata}) => ({...metadata,source_location:metadata.owner}));
}
export function checkCustomModule(m:CustomRecapModule) {
  const positive = (n:number,cap:number) => Number.isInteger(n) && n>=1 && n<=cap;
  if (!m || !/^[a-z][a-z0-9_-]{0,79}$/.test(m.id) || !positive(m.version,2147483647) ||
      !["public","operator-overlay"].includes(m.owner) || typeof m.description!=="string" || !m.description.trim() ||
      !m.inputs || typeof m.inputs!=="object" || Array.isArray(m.inputs) || !m.output || m.output.type!=="string" ||
      m.permissions?.network!==false || m.permissions?.secrets!==false || !Array.isArray(m.permissions.data) ||
      !m.permissions.data.every(k=>["article","attachment","adapter_record"].includes(k)) ||
      !positive(m.limits?.timeMs,2000) || !positive(m.limits.outputBytes,50000) || !positive(m.limits.items,200) ||
      typeof m.render!=="function") invalid("Invalid custom module contract.");
}
// Operator code is reviewed at build time. Execute its self-contained function
// with a synchronous deadline, copied input and no application closures.
export function renderCustom(m:CustomRecapModule,items:PoolItem[]):string {
  checkCustomModule(m);
  const input=items.filter(i=>m.permissions.data.includes(i.record_type??"article")).slice(0,m.limits.items)
    .map(i=>({id:i.id,title:i.title,feed_id:i.feed_id,feed_type:i.feed_type,record_type:i.record_type??"article",record:i.record,
      url:i.url,excerpt:i.excerpt,content:i.content?.slice(0,16000)}));
  const method=Function.prototype.toString.call(m.render);
  const expression=/^render\s*\(/.test(method)?"function "+method:method;
  const result=runInNewContext("("+expression+")(JSON.parse(input))",{input:JSON.stringify(input)},{
    timeout:m.limits.timeMs,contextCodeGeneration:{strings:false,wasm:false},microtaskMode:"afterEvaluate",
  });
  if (typeof result!=="string" || Buffer.byteLength(result)>m.limits.outputBytes) invalid("Custom module exceeded its output contract.");
  return result;
}
