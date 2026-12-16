import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requireAuth } from "../middleware/auth.js";
import { feedSearchLimit } from "../middleware/requestLimits.js";
import * as service from "../recapModules/service.js";
import { invalid, RecapModuleError } from "../recapModules/types.js";

export const recapModulesRoutes=new Hono();
const routes=recapModulesRoutes;
routes.use("*",requireAuth,async(c,next)=>{
  if(!c.get("userId")||c.get("isCron"))return c.json({error:"Owner session required"},403);
  c.header("Cache-Control","no-store");
  if(c.req.method!=="GET")return feedSearchLimit(c,next);
  await next();
});
routes.use("*",bodyLimit({maxSize:1024*1024,onError:c=>c.json({error:"Recap request too large"},413)}));
routes.onError((err,c)=>{
  if(err instanceof RecapModuleError){
    const status={validation:400,not_found:404,limit:422,conflict:409} as const;
    return c.json({code:err.code,error:err.message},status[err.code]);
  }
  console.error("Recap module service failure");
  return c.json({error:"Recap module service unavailable"},500);
});
const uid=(c:Context)=>c.get("userId");
async function body(c:Context) {
  try{
    const value=await c.req.json();
    if(!value||typeof value!=="object"||Array.isArray(value))invalid("Expected JSON object");
    return value;
  }catch{invalid("Expected JSON object");}
}
routes.get("/dictionary",async c=>c.json(await service.getDictionary(uid(c))));
routes.patch("/dictionary",async c=>c.json(await service.updateDictionary(uid(c),await body(c),"ui")));
routes.get("/types",c=>c.json(service.listModuleTypes()));
routes.get("/editions",async c=>c.json(await service.listEditions(uid(c))));
routes.post("/editions",async c=>c.json(await service.createEdition(uid(c),await body(c),"ui"),201));
routes.get("/editions/:id",async c=>c.json(await service.getEdition(uid(c),c.req.param("id"))));
routes.patch("/editions/:id",async c=>{
  const {expected_version,...patch}=await body(c);
  return c.json(await service.updateEdition(uid(c),c.req.param("id"),patch,expected_version,"ui"));
});
routes.delete("/editions/:id",async c=>c.json(await service.deleteEdition(uid(c),c.req.param("id"),"ui")));
routes.post("/editions/:id/reorder",async c=>c.json(await service.reorderModules(uid(c),c.req.param("id"),(await body(c)).ordered_ids,"ui")));
routes.get("/editions/:id/modules",async c=>c.json(await service.listModules(uid(c),c.req.param("id"))));
routes.post("/editions/:id/modules",async c=>c.json(await service.createModule(uid(c),c.req.param("id"),await body(c),"ui"),201));
routes.get("/modules/:id",async c=>c.json(await service.getModule(uid(c),c.req.param("id"))));
routes.patch("/modules/:id",async c=>{
  const {expected_version,...patch}=await body(c);
  return c.json(await service.updateModule(uid(c),c.req.param("id"),patch,expected_version,"ui"));
});
routes.delete("/modules/:id",async c=>c.json(await service.deleteModule(uid(c),c.req.param("id"),"ui")));
routes.get("/revisions",async c=>c.json(await service.listRevisions(uid(c),{dictionary:c.req.query("dictionary")==="true",editionId:c.req.query("edition_id"),moduleId:c.req.query("module_id"),cursor:c.req.query("cursor")})));
routes.post("/revisions/:id/rollback",async c=>c.json(await service.rollback(uid(c),c.req.param("id"),"ui")));
routes.post("/editions/:id/preview",async c=>c.json(await service.previewEdition(uid(c),c.req.param("id"),await body(c))));
