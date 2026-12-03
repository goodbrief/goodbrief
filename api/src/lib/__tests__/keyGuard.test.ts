import { describe, it, expect } from "vitest";
import { assertNotOwnerPaidKey, OwnerKeyLeakError } from "../llmUsage.js";

const OWNER = "00000000-0000-4000-8000-000000000001";

describe("assertNotOwnerPaidKey (owner-paid-key tripwire)", () => {
  it("blocks a non-owner running on the owner's paid key", async () => {
    await expect(assertNotOwnerPaidKey("some-other-user", "global")).rejects.toBeInstanceOf(OwnerKeyLeakError);
  });

  it("allows the owner on his own paid key", async () => {
    await expect(assertNotOwnerPaidKey(OWNER, "global")).resolves.toBeUndefined();
  });

  it("allows a non-owner on their own key", async () => {
    await expect(assertNotOwnerPaidKey("some-other-user", "custom")).resolves.toBeUndefined();
  });

  it("ignores anonymous calls (dormant demo surface is the owner's own bill)", async () => {
    await expect(assertNotOwnerPaidKey(null, "global")).resolves.toBeUndefined();
  });

  it("allows a non-owner on the shared free key", async () => {
    await expect(assertNotOwnerPaidKey("some-other-user", "free")).resolves.toBeUndefined();
  });
});
