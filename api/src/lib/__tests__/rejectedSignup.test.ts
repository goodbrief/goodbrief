import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
import {readFileSync} from "node:fs";
const state=vi.hoisted(()=>({sql:vi.fn(),release:vi.fn(),getUser:vi.fn(),deleteUser:vi.fn(),updateUser:vi.fn(),revokeRefreshTokens:vi.fn()}));
vi.mock("../db.js",()=>({queryOne:vi.fn(),queryRows:vi.fn(),query:vi.fn(),getPool:()=>({connect:async()=>({query:state.sql,release:state.release})})}));
vi.mock("../userDeletion.js",()=>({deleteUserAccount:vi.fn(),deletionAuditId:()=>"hash-only"}));
vi.mock("../firebase.js",()=>({getAuth:()=>state}));
vi.mock("../secrets.js",()=>({getSecret:vi.fn(async()=>"test-only")}));
vi.mock("../errorLogger.js",()=>({logError:vi.fn()}));
import {getSecret} from "../secrets.js";
import {queryOne,queryRows,query} from "../db.js";
import {deleteUserAccount} from "../userDeletion.js";
import {purgeRejectedSignup,rejectSignup,rejectExpiredSignups} from "../rejectedSignup.js";
beforeEach(()=>{
  vi.resetAllMocks();
  state.sql.mockResolvedValue({rows:[{locked:true}]});
  state.getUser.mockResolvedValue({email:"verified@example.invalid",emailVerified:true});
  vi.stubGlobal("fetch",vi.fn().mockResolvedValue({ok:true}));
});
afterEach(()=>vi.unstubAllGlobals());
describe("rejected signup purge",()=>{
  it("keeps daily cleanup behind Scheduler OIDC",()=>{
    const routes=readFileSync(new URL("../../routes/admin.ts",import.meta.url),"utf8");
    expect(routes).toContain('adminRoutes.post("/expire-signups", requireScheduler,');
  });
  for(const profile of [null,{approved:true,signup_rejected_at:new Date()},{approved:false,signup_rejected_at:null}]) {
    it("refuses missing, approved or undecided accounts",async()=>{
      vi.mocked(queryOne).mockResolvedValue(profile);
      await expect(purgeRejectedSignup("uid")).rejects.toThrow("not a confirmed");
      expect(deleteUserAccount).not.toHaveBeenCalled();
    });
  }
  it("uses the full existing erasure path only after the denial is claimed",async()=>{
    vi.mocked(queryOne).mockResolvedValue({approved:false,signup_rejected_at:new Date()});
    await purgeRejectedSignup("rejected");
    expect(deleteUserAccount).toHaveBeenCalledExactlyOnceWith("rejected");
  });
  it("does not hide cleanup failures",async()=>{
    vi.mocked(queryOne).mockResolvedValue({approved:false,signup_rejected_at:new Date()});
    vi.mocked(deleteUserAccount).mockRejectedValue(new Error("storage failed"));
    await expect(purgeRejectedSignup("rejected")).rejects.toThrow("storage failed");
  });
  it("keeps the retry profile when Firebase deletion fails",async()=>{
    vi.mocked(queryOne).mockResolvedValue({approved:false,signup_rejected_at:new Date()});
    state.deleteUser.mockRejectedValue(new Error("Firebase unavailable"));
    await expect(purgeRejectedSignup("uid")).rejects.toThrow("Firebase unavailable");
    expect(deleteUserAccount).not.toHaveBeenCalled();
  });
  it("retries storage cleanup when the identity was already deleted",async()=>{
    vi.mocked(queryOne).mockResolvedValue({approved:false,signup_rejected_at:new Date()});
    state.deleteUser.mockRejectedValue({code:"auth/user-not-found"});
    await purgeRejectedSignup("uid");
    expect(deleteUserAccount).toHaveBeenCalledWith("uid");
  });
  it("does nothing if approval won the claim",async()=>{
    vi.mocked(queryOne).mockResolvedValue(null);
    expect(await rejectSignup("uid")).toBeNull();
    expect(state.getUser).not.toHaveBeenCalled();expect(deleteUserAccount).not.toHaveBeenCalled();
    expect(state.release).toHaveBeenCalledWith(false);
  });
  it("skips overlapping workers without touching the signup",async()=>{
    state.sql.mockResolvedValue({rows:[{locked:false}]});
    expect(await rejectSignup("uid")).toBeNull();
    expect(queryOne).not.toHaveBeenCalled();
  });
  it("sends the existing verified-address rejection before identity/data erasure",async()=>{
    vi.mocked(queryOne).mockResolvedValue({user_id:"uid",display_name:"<Test>",approved:false,signup_rejected_at:new Date()});
    expect(await rejectSignup("uid")).toMatchObject({emailSent:true});
    expect(fetch).toHaveBeenCalledWith("https://api.resend.com/emails",expect.objectContaining({headers:expect.objectContaining({"Idempotency-Key":"signup-rejection-hash-only"})}));
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string).html).toContain("&lt;Test&gt;");
    expect(vi.mocked(query).mock.invocationCallOrder[0]).toBeLessThan(state.deleteUser.mock.invocationCallOrder[0]);
    expect(state.deleteUser.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(deleteUserAccount).mock.invocationCallOrder[0]);
  });
  it("finishes a claimed rejection when signup mail is unconfigured",async()=>{
    vi.mocked(queryOne).mockResolvedValue({user_id:"uid",approved:false,signup_rejected_at:new Date()});
    vi.mocked(getSecret).mockResolvedValueOnce("");
    expect(await rejectSignup("uid")).toMatchObject({emailSent:false});
    expect(fetch).not.toHaveBeenCalled();
    expect(deleteUserAccount).toHaveBeenCalledExactlyOnceWith("uid");
  });
  it("keeps failed email delivery retryable without deleting the identity",async()=>{
    vi.mocked(queryOne).mockResolvedValue({user_id:"uid"});
    vi.mocked(fetch).mockResolvedValue({ok:false,status:503} as Response);
    await expect(rejectSignup("uid")).rejects.toThrow("503");
    expect(state.deleteUser).not.toHaveBeenCalled();expect(deleteUserAccount).not.toHaveBeenCalled();
  });
  it.each([false,true])("does not resend recorded email or email unverified addresses (%s)",async(recorded)=>{
    vi.mocked(queryOne).mockResolvedValue({user_id:"uid",approved:false,signup_rejected_at:new Date(),rejection_email_sent_at:recorded?new Date():null});
    state.getUser.mockResolvedValue({email:"someone@example.invalid",emailVerified:recorded});
    await rejectSignup("uid");
    expect(fetch).not.toHaveBeenCalled();expect(deleteUserAccount).toHaveBeenCalledWith("uid");
  });
  it("reports a bounded expired sweep without stopping on one failure",async()=>{
    vi.mocked(queryRows).mockResolvedValue([{user_id:"one"},{user_id:"two"}]);
    vi.mocked(queryOne).mockRejectedValueOnce(new Error("temporary")).mockResolvedValueOnce(null);
    expect(await rejectExpiredSignups()).toEqual({checked:2,deleted:0,skipped:1,failed:1});
    expect(vi.mocked(queryRows).mock.calls[0][0]).toContain("LIMIT 50");
  });
});
