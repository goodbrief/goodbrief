import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { fetchProfile } from "@/lib/profileApi";
import { scheduleTimeZone } from "@/lib/scheduleTimeZone";
import { useSessionTimeZone } from "./useSessionTimeZone";

vi.mock("@/lib/profileApi", () => ({ fetchProfile: vi.fn() }));

it("defers a new story's implicit zone until the profile loads and fences late reads after a save", async () => {
  let finish: (profile: Awaited<ReturnType<typeof fetchProfile>>) => void;
  vi.mocked(fetchProfile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const { result } = renderHook(() => useSessionTimeZone("reader", 0));
  expect(result.current.zone).toBe(scheduleTimeZone);
  expect(result.current.draftZone).toBeUndefined();
  act(() => result.current.onSave("Asia/Tokyo"));
  await act(async () => finish({display_name:null, preferences:{time_zone:"America/New_York"}}));
  expect(result.current).toMatchObject({zone:"Asia/Tokyo", draftZone:"Asia/Tokyo", displayZone:"Asia/Tokyo"});
  vi.mocked(fetchProfile).mockResolvedValueOnce({display_name:null, preferences:{time_zone:null}});
  act(() => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(result.current).toMatchObject({zone:scheduleTimeZone, draftZone:scheduleTimeZone, displayZone:undefined}));
});
