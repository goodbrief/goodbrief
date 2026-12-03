import { beforeEach, describe, expect, it, vi } from "vitest";
const {rows} = vi.hoisted(()=>({rows:vi.fn(async()=>[])}));
vi.mock("../mcpReadDb.js",()=>({queryRows:rows,queryOne:vi.fn()}));
import { executeReadTool } from "../mcpReadTools.js";
beforeEach(()=>vi.clearAllMocks());
describe("MCP X usage ownership and bounds",()=>{
  it("binds the authenticated owner and exposes counts only",async()=>{
    const result=await executeReadTool("alice",new Set(["articles:read"]),"get_x_usage",{days:7});
    expect(result).toMatchObject({days:7,rows:[]});
    expect(rows).toHaveBeenCalledWith(expect.stringContaining("u.user_id=$1"),["alice",7,null]);
  });
  it.each([{days:91},{days:"30"},{days:0},{user_id:"bob"},{feed_id:"not-an-id"}])("rejects unsupported ranges and owner overrides before querying",async args=>{
    await expect(executeReadTool("alice",new Set(["articles:read"]),"get_x_usage",args)).rejects.toThrow();
    expect(rows).not.toHaveBeenCalled();
  });
  it("requires the article/library read scope",async()=>{
    await expect(executeReadTool("alice",new Set(),"get_x_usage",{})).rejects.toThrow("articles:read");
    expect(rows).not.toHaveBeenCalled();
  });
});
