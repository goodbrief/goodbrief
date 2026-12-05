#!/usr/bin/env node
// Run with the locked API TypeScript loader from the repository root.
import { readFileSync, statSync } from "node:fs";
import { parseArgs } from "node:util";
import { planLegacy, legacyPrompt } from "../../api/src/recapModules/legacyImport.js";
import { composeRecapPrompt } from "../../api/src/recapModules/compose.js";
import { promptDiff } from "../../api/src/recapModules/tools/promptDiff.js";

try {
  const {values}=parseArgs({options:{settings:{type:"string"},feeds:{type:"string"},pool:{type:"string"},seed:{type:"string"}}});
  function read(path:string|undefined) {
    if(!path||!statSync(path).isFile()||statSync(path).size>16*1024*1024)throw Error();
    return JSON.parse(readFileSync(path,"utf8"));
  }
  const settings=read(values.settings),feeds=read(values.feeds),pool=read(values.pool),seed=values.seed?read(values.seed):{};
  for(const p of planLegacy(settings,feeds,seed)){
    const before=legacyPrompt(p.edition.key,settings,pool,{},seed);
    const after=composeRecapPrompt(p.edition,p.modules,pool,{language:settings.recap_output_language}).system;
    process.stdout.write([p.edition.key,"LEGACY",before,"MODULE",after,"DIFF",promptDiff(before,after)].join("\n")+"\n");
  }
}catch{
  console.error("Expected bounded JSON inputs: --settings FILE --feeds FILE --pool FILE [--seed FILE]");
  process.exitCode=1;
}
