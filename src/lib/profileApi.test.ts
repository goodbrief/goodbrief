import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/firebase-auth", () => ({ getIdToken:vi.fn(async()=>"alice"),getCurrentUser:vi.fn() }));
vi.mock("@/lib/http", () => ({ http:{get:vi.fn(),patch:vi.fn()},ApiError:class extends Error{} }));
import { getIdToken, getCurrentUser } from "@/lib/firebase-auth";
import { http } from "@/lib/http";
import { fetchProfile, invalidateProfileReads } from "./profileApi";
import { fetchAppearance } from "./appearance";
import { fetchUserPreferences, fetchAISettingsPreferences, invalidatePreferencesCache } from "./preferencesApi";
function deferred<T>() {let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>{resolve=r;});return {promise,resolve};}
const profile=(theme="swiss")=>({display_name:null,preferences:{theme}});
beforeEach(()=>{vi.resetAllMocks();vi.mocked(getIdToken).mockResolvedValue("alice");
  vi.mocked(getCurrentUser).mockReturnValue({uid:"alice"} as ReturnType<typeof getCurrentUser>);invalidatePreferencesCache();});

describe("session-scoped concurrent profile reads",()=>{
  it("shares appearance/preferences bootstrap, without retaining profile results for later resume",async()=>{
    const held=deferred<ReturnType<typeof profile>>();
    vi.mocked(http.get).mockReturnValueOnce(held.promise).mockResolvedValue(profile("apple"));
    const appearance=fetchAppearance(),prefs=fetchUserPreferences();
    await vi.waitFor(()=>expect(http.get).toHaveBeenCalledTimes(1));
    held.resolve(profile());
    expect((await appearance).theme).toBe("swiss");expect((await prefs).theme).toBe("swiss");
    expect((await fetchAppearance()).theme).toBe("apple");expect(http.get).toHaveBeenCalledTimes(2);
    expect(http.get).toHaveBeenCalledWith("/api/auth/profile",{timeoutMs:10000});
  });
  it("does not share requests or cached preferences across changed session tokens",async()=>{
    const old=deferred<ReturnType<typeof profile>>();
    vi.mocked(http.get).mockReturnValueOnce(old.promise).mockResolvedValue(profile("apple"));
    const alice=fetchUserPreferences();await vi.waitFor(()=>expect(http.get).toHaveBeenCalledTimes(1));
    const rejected=expect(alice).rejects.toThrow("Account session changed");
    vi.mocked(getIdToken).mockResolvedValue("bob");
    vi.mocked(getCurrentUser).mockReturnValue({uid:"bob"} as ReturnType<typeof getCurrentUser>);
    expect((await fetchUserPreferences()).theme).toBe("apple");
    old.resolve(profile("bloomberg"));await rejected;
    expect((await fetchUserPreferences()).theme).toBe("apple");
    expect(http.get).toHaveBeenCalledTimes(2);
  });
  it("a read preceding invalidation cannot populate the post-save cache",async()=>{
    const old=deferred<ReturnType<typeof profile>>();
    vi.mocked(http.get).mockReturnValueOnce(old.promise).mockResolvedValue(profile("apple"));
    const before=fetchUserPreferences();await vi.waitFor(()=>expect(http.get).toHaveBeenCalledTimes(1));
    invalidatePreferencesCache();
    expect((await fetchUserPreferences()).theme).toBe("apple");
    old.resolve(profile());await before;
    expect((await fetchUserPreferences()).theme).toBe("apple");
  });
  it("does not retain rejected reads, and never reads private keys for appearance",async()=>{
    vi.mocked(http.get).mockRejectedValueOnce(new Error("temporary")).mockResolvedValue(profile());
    await expect(fetchProfile()).rejects.toThrow("temporary");
    await fetchAppearance();expect(http.get).toHaveBeenCalledTimes(2);
    expect(vi.mocked(http.get).mock.calls.every(([path])=>path==="/api/auth/profile")).toBe(true);
  });
  it("does not return the previous account's cached API keys",async()=>{
    vi.mocked(http.get).mockImplementation(async(path)=>path==="/api/auth/api-keys"?{api_keys:{gemini:"synthetic-alice"}}:profile());
    expect((await fetchAISettingsPreferences()).api_keys?.gemini).toBe("synthetic-alice");
    vi.mocked(getIdToken).mockResolvedValue("bob");
    vi.mocked(http.get).mockImplementation(async(path)=>path==="/api/auth/api-keys"?{api_keys:{}}:profile("apple"));
    expect((await fetchAISettingsPreferences()).api_keys).toEqual({});
  });
  it("rejects signed-out reads instead of returning any cached account data",async()=>{
    vi.mocked(http.get).mockResolvedValue(profile());await fetchUserPreferences();
    vi.mocked(getIdToken).mockResolvedValue(null);
    await expect(fetchUserPreferences()).rejects.toThrow("Not authenticated");
    await expect(fetchProfile()).rejects.toThrow("Not authenticated");
    invalidateProfileReads();
  });
  it("rechecks account identity after the final asynchronous token check",async()=>{
    const checked=deferred<string>();
    vi.mocked(getIdToken).mockResolvedValueOnce("alice").mockReturnValueOnce(checked.promise);
    vi.mocked(http.get).mockResolvedValue(profile());
    const rejected=expect(fetchProfile()).rejects.toThrow("Account session changed");
    await vi.waitFor(()=>expect(getIdToken).toHaveBeenCalledTimes(2));
    vi.mocked(getCurrentUser).mockReturnValue({uid:"bob"} as ReturnType<typeof getCurrentUser>);
    checked.resolve("alice");await rejected;
  });
});
