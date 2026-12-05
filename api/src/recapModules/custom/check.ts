import ts from "typescript";
import { checkCustomModule, customModules } from "./registry.js";
const denied=new Set(["fetch","getSecret","require","process","global","globalThis","import","WebSocket","XMLHttpRequest","eval","Function"]);
const seen=new Set<string>();
for(const entry of customModules) {
  checkCustomModule(entry);
  const key=entry.id+"@"+entry.version;
  if(seen.has(key))throw new Error("Duplicate custom recap module");
  seen.add(key);
  const method=Function.prototype.toString.call(entry.render);
  const source=ts.createSourceFile("render.ts",/^render\s*\(/.test(method)?"({"+method+"})":"("+method+")",ts.ScriptTarget.Latest,true);
  const scan=(node:ts.Node)=>{
    if(node.kind===ts.SyntaxKind.ImportKeyword||ts.isIdentifier(node)&&denied.has(node.text)||
      ts.isStringLiteral(node)&&/(?:^|\/)(?:db|ssrf|secrets)(?:\.[jt]s)?$/.test(node.text))throw new Error("Forbidden dependency in custom recap renderer");
    ts.forEachChild(node,scan);
  };
  scan(source);
}
console.log("Validated custom recap module contracts:",seen.size);
