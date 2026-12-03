import type { Context, Next } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
const { one }=vi.hoisted(()=>({one:vi.fn()}));
vi.mock("../../lib/db.js",()=>({queryOne:one,query:vi.fn(),queryRows:vi.fn(),getPool:vi.fn()}));
vi.mock("../../middleware/auth.js",()=>({
  requireAuth:async(c:Context,next:Next)=>{c.set("userId","alice");await next();},
  requireCron:async(_c:Context,next:Next)=>{await next();},
}));
import { feedsRoutes } from "../feeds.js";
beforeEach(()=>{vi.clearAllMocks();one.mockResolvedValue({id:"owned",recap_priority:"high",recap_placement:"research"});});
const patch=(body:object)=>feedsRoutes.request("/owned",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
describe("HTTP feed recap policy",()=>{
  it.each([{x_polling:{frequency:"twice_daily",hours:[5,5]}},{x_last_success_at:"2099-01-01"},{news_freshness:"unlimited"}])("rejects invalid X cost settings before writing",async config=>{
    one.mockResolvedValueOnce({feed_type:"x",url:"x-news://AI",extraction_config:{news_query:"AI"}});
    expect((await patch({extraction_config_patch:config})).status).toBe(400);
    expect(one).toHaveBeenCalledTimes(1);
  });
  it("merges X cadence settings through the same owner-bound route without touching page limits",async()=>{
    one.mockResolvedValueOnce({feed_type:"x",url:"x-news://AI",extraction_config:{news_query:"AI",max_results:50}});
    const config={x_polling:{frequency:"twice_daily",hours:[5,16]},news_freshness:"recent"};
    expect((await patch({extraction_config_patch:config})).status).toBe(200);
    expect(one.mock.calls[1][0]).toContain("extraction_config = COALESCE(extraction_config");
    expect(one.mock.calls[1][1]).toEqual([JSON.stringify(config),"owned","alice"]);
  });
  it("normalizes show URLs on creation using the backend source contract",async()=>{
    const response=await feedsRoutes.request("/",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({title:"Show",feed_type:"youtube",url:"https://www.youtube.com/show/VLPLM4u6XbiXf5rnUvH5NLdV_It2QLgbHBDZ?sbp=tracking"})});
    expect(response.status).toBe(200);
    expect(one.mock.calls[0][1]).toContain("youtube://playlist:PLM4u6XbiXf5rnUvH5NLdV_It2QLgbHBDZ");
  });
  it("rejects invalid YouTube input instead of saving a broken source",async()=>{
    const response=await feedsRoutes.request("/",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({title:"Show",feed_type:"youtube",url:"not-a-source"})});
    expect(response.status).toBe(400);expect(one).not.toHaveBeenCalled();
  });
  it("normalizes edits only after checking source ownership",async()=>{
    one.mockResolvedValueOnce({feed_type:"youtube"});
    const response=await patch({url:"https://youtube.com/@example"});
    expect(response.status).toBe(200);
    expect(one.mock.calls[0][1]).toEqual(["owned","alice"]);
    expect(one.mock.calls[1][1]).toEqual(["youtube://@example","owned","alice"]);
  });
  it("patches explicit fields using authenticated ownership, ignoring supplied owner",async()=>{
    const response=await patch({recap_priority:"high",recap_placement:"research",user_id:"bob"});
    expect(response.status).toBe(200);
    expect(one).toHaveBeenCalledWith(expect.stringContaining("AND user_id = $4"),["high","research","owned","alice"]);
  });
  it.each([{recap_priority:null},{recap_priority:"urgent"},{recap_placement:"arbitrary"}])("rejects invalid settings without a write",async body=>{
    expect((await patch(body)).status).toBe(400);expect(one).not.toHaveBeenCalled();
  });
  it("returns not found for an unowned feed",async()=>{
    one.mockResolvedValue(null);expect((await patch({recap_priority:"high"})).status).toBe(404);
  });
  it("accepts explicit policy on channel creation",async()=>{
    const response=await feedsRoutes.request("/",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({title:"Research",feed_type:"agent_news",recap_priority:"high",recap_placement:"research"})});
    expect(response.status).toBe(200);
    expect(one.mock.calls[0][0]).toContain("recap_priority, recap_placement");
    expect(one.mock.calls[0][1]).toEqual(expect.arrayContaining(["alice","high","research"]));
  });
});
