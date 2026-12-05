// Inspect the registered renderer implementation and its local runtime imports.
// Types, descriptions and schema labels do not grant capabilities.
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname,resolve } from "node:path";
const api = createRequire(new URL("../api/package.json", import.meta.url));
const ts = api("typescript");
const root=fileURLToPath(new URL("../api/",import.meta.url));
const config=ts.readConfigFile(resolve(root,"tsconfig.json"),ts.sys.readFile);
const parsed=ts.parseJsonConfigFileContent(config.config,ts.sys,root);
const program=ts.createProgram(parsed.fileNames,parsed.options);
const seen=new Set();
const forbidden=/^(?:node:)?(?:http|https|http2|net|tls|dns|child_process|fs|worker_threads|vm|module)(?:\/|$)|^(?:pg|undici|firebase-admin|@google-cloud)(?:\/|$)|(?:^|\/)(?:db|ssrf|secrets)(?:\.[jt]s)?$/;
function verify(file){
  if(seen.has(file.fileName))return;
  seen.add(file.fileName);
  function walk(node){
    if(ts.isIdentifier(node)&&["fetch","getSecret","require","WebSocket","XMLHttpRequest","process"].includes(node.text)||node.kind===ts.SyntaxKind.ImportKeyword)
      throw new Error("Forbidden capability in custom recap implementation");
    ts.forEachChild(node,walk);
  }
  for(const statement of file.statements){
    const name=statement.moduleSpecifier?.text;
    if(name){
      if(statement.importClause?.isTypeOnly||statement.isTypeOnly)continue;
      if(forbidden.test(name))throw new Error("Forbidden dependency in custom recap implementation");
      if(name.startsWith(".")){
        const target=ts.resolveModuleName(name,file.fileName,parsed.options,ts.sys).resolvedModule?.resolvedFileName;
        const dependency=target&&program.getSourceFile(target);
        if(!dependency)throw new Error("Unresolved custom recap dependency");
        verify(dependency);
      }else throw new Error("Custom recap renderers must use local pure dependencies");
    }
    walk(statement);
  }
}
for(const file of program.getSourceFiles()){
  if(file.isDeclarationFile||!file.fileName.startsWith(resolve(root,"src"))||file.fileName.endsWith(".test.ts"))continue;
  function find(node){
    if(ts.isObjectLiteralExpression(node)){
      const keys=node.properties.map(p=>p.name?.getText(file));
      if(keys.includes("render")&&["permissions","limits","owner","version"].every(k=>keys.includes(k)))verify(file);
    }
    ts.forEachChild(node,find);
  }
  find(file);
}
const result = spawnSync(process.execPath, ["--import",api.resolve("tsx"),resolve(dirname(api.resolve("./package.json")),"src/recapModules/custom/check.ts")], {stdio:"inherit"});
process.exitCode = result.status ?? 1;
