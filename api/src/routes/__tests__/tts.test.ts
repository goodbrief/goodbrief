import type { Context, Next } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
const mocks=vi.hoisted(()=>({preview:vi.fn(),voices:vi.fn()}));
vi.mock("../../middleware/auth.js",()=>({requireAuth:async(c:Context,next:Next)=>{if(!c.req.header("Authorization")) return c.json({error:"Unauthorized"},401);c.set("userId","alice");await next();}}));
vi.mock("../../lib/ttsGemini.js",()=>({previewGeminiTts:mocks.preview,listGeminiVoices:mocks.voices,TtsProviderError:class extends Error {}}));
import { ttsRoutes } from "../tts.js";
const app=new Hono().route("/api/tts",ttsRoutes), headers={Authorization:"Bearer test","Content-Type":"application/json"};
describe("speech endpoints",()=>{
  beforeEach(()=>{vi.clearAllMocks();mocks.preview.mockResolvedValue(Buffer.from("RIFFaudio"));mocks.voices.mockResolvedValue({voices:[]});});
  it("requires authentication for both endpoints",async()=>{
    expect((await app.request("/api/tts/voices")).status).toBe(401);
    expect((await app.request("/api/tts/preview",{method:"POST"})).status).toBe(401);
    expect(mocks.preview).not.toHaveBeenCalled();expect(mocks.voices).not.toHaveBeenCalled();
  });
  it("never accepts a caller's user ID or key and returns private audio",async()=>{
    const r=await app.request("/api/tts/preview",{method:"POST",headers,body:JSON.stringify({userId:"bob",user_id:"bob",apiKey:"bad",provider:"gemini",voice:"Kore",text:"Hello"})});
    expect(r.status).toBe(200);expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(r.headers.get("content-type")).toBe("audio/wav");
    expect(mocks.preview).toHaveBeenCalledWith("alice",{provider:"gemini",voice:"Kore",model:undefined,style:undefined},"Hello");
  });
  it("bounds text and malformed bodies before spending quota",async()=>{
    for(const body of ["{",JSON.stringify({text:""}),JSON.stringify({text:"a".repeat(401)})]) expect((await app.request("/api/tts/preview",{method:"POST",headers,body})).status).toBe(400);
    expect(mocks.preview).not.toHaveBeenCalled();
  });
  it("bounds catalog filters and scopes reads to authenticated user",async()=>{
    expect((await app.request("/api/tts/voices?search="+"a".repeat(101),{headers})).status).toBe(400);
    await app.request("/api/tts/voices?user_id=bob&language=en-GB",{headers});
    expect(mocks.voices).toHaveBeenCalledWith("alice",expect.objectContaining({language:"en-GB"}));
  });
});
