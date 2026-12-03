import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>({read:vi.fn(),save:vi.fn(),owner:vi.fn()}));
vi.mock("@/lib/preferencesApi",()=>({fetchUserPreferences:mocks.read,saveUserPreferences:mocks.save}));
vi.mock("@/lib/auth",()=>({getCurrentUser:mocks.owner}));
import { useNavigationPreferences } from "./useNavigationPreferences";
beforeEach(()=>{vi.clearAllMocks();mocks.read.mockResolvedValue({sidebar_sections:{feeds:false,navOrder:["notes","feeds"],navHidden:["x"]}});mocks.save.mockResolvedValue(undefined);mocks.owner.mockReturnValue({id:"alice"});});
afterEach(cleanup);
describe("Shared navigation preferences",()=>{
  it("loads without autosaving and preserves collapse settings on an explicit save",async()=>{
    const {result}=renderHook(()=>useNavigationPreferences("alice"));
    await waitFor(()=>expect(result.current.navOrder.slice(0,2)).toEqual(["notes","feeds"]));
    expect(result.current.navHidden).toEqual(["x"]);expect(mocks.save).not.toHaveBeenCalled();
    await act(async()=>{await result.current.saveNavigation(["feeds","notes"],["notes"]);});
    expect(mocks.save).toHaveBeenCalledWith({sidebar_sections:{feeds:false,navOrder:["feeds","notes"],navHidden:["notes"]}});
    expect(result.current.navHidden).toEqual(["notes"]);
  });
  it("does not persist a draft after the signed-in account changes",async()=>{
    const {result}=renderHook(()=>useNavigationPreferences("alice"));
    await waitFor(()=>expect(result.current.navHidden).toEqual(["x"]));
    mocks.owner.mockReturnValue({id:"bob"});
    await expect(result.current.saveNavigation(["notes"],[])).rejects.toThrow("account changed");
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("retries preference loading after same-account MFA verification",async()=>{
    mocks.read.mockRejectedValueOnce(new Error("MFA required"));
    const {result,rerender}=renderHook(({revision})=>useNavigationPreferences("alice",revision),{initialProps:{revision:0}});
    await waitFor(()=>expect(mocks.read).toHaveBeenCalledTimes(1));
    rerender({revision:1});
    await waitFor(()=>expect(result.current.navHidden).toEqual(["x"]));
    expect(mocks.read).toHaveBeenCalledTimes(2);
  });
});
