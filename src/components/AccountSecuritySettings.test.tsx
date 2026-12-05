import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { reauthenticateWithCredential, updateCurrentUser } from "firebase/auth";
import { beginTotpEnrollment } from "@/lib/multiFactorAuth";
import { auth, signOut } from "@/lib/firebase-auth";
import { ApiError, http } from "@/lib/http";
import { signInWithPasskey } from "@/lib/passkeys";
import { Toaster } from "@/components/ui/toaster";
import AccountSecuritySettings from "./AccountSecuritySettings";

const fixture = vi.hoisted(() => ({
  uid: "owner", email: "owner@example.com", getIdToken: vi.fn(), getIdTokenResult: vi.fn(),
}));
vi.mock("@/lib/firebase-auth", () => ({ auth: { currentUser: fixture }, signOut: vi.fn() }));
vi.mock("firebase/auth", async importOriginal => ({
  ...await importOriginal<typeof import("firebase/auth")>(),
  updateCurrentUser: vi.fn(), reauthenticateWithCredential: vi.fn(),
}));
vi.mock("@/lib/multiFactorAuth", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/multiFactorAuth")>(), beginTotpEnrollment: vi.fn(),
}));
vi.mock("@/lib/passkeys", () => ({ passkeysSupported: () => true, signInWithPasskey: vi.fn() }));
vi.mock("@/lib/http", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/http")>(), http: { get: vi.fn(), post: vi.fn() },
}));

const key = { id: "fixture-key", name: "Backup key" };
async function confirmRemoval(trusted = false) {
  vi.mocked(http.get).mockResolvedValue({ passkeys: [key], totp: [{ uid: "app", name: "Test app", trusted }], totp_enabled: true });
  render(<><Toaster /><AccountSecuritySettings /></>);
  fireEvent.click(within((await screen.findByText(key.name)).parentElement!).getByRole("button", { name: "Remove" }));
  fireEvent.click(await screen.findByRole("button", { name: "Remove method" }));
  return within(await screen.findByRole("dialog", { name: "Verify your identity" }));
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(auth, { currentUser: fixture });
  vi.mocked(updateCurrentUser).mockImplementation(async (target, user) => {
    Object.assign(target, { currentUser: { ...user } });
  });
});
afterEach(cleanup);
it("offers only passkey proof with an untrusted authenticator, removes the row and explains sign-out", async () => {
  const dialog = await confirmRemoval();
  expect(dialog.queryByLabelText("Current password")).not.toBeInTheDocument();
  fireEvent.click(dialog.getByRole("button", { name: "Verify with a passkey" }));
  await waitFor(() => expect(signOut).toHaveBeenCalledWith(auth));
  expect(signInWithPasskey).toHaveBeenCalledExactlyOnceWith(true);
  expect(http.post).toHaveBeenCalledWith("/api/auth/security/passkeys/fixture-key/remove", { confirm: true }, { retry: false });
  expect(screen.queryByText(key.name)).not.toBeInTheDocument();
  expect(screen.getAllByText("Passkey removed. Sign in again.").length).toBeGreaterThan(0);
});
it("offers password plus an authenticator when the account has a trusted TOTP factor", async () => {
  const dialog = await confirmRemoval(true);
  expect(dialog.getByLabelText("Current password")).toBeInTheDocument();
  expect(dialog.getByRole("button", { name: "Verify with a passkey" })).toBeInTheDocument();
});
it.each([{ code: "MFA_REQUIRED" }, { error: "Use a registered passkey or authenticator app first" }])(
  "keeps the passkey listed and surfaces the MFA denial %o", async body => {
  vi.mocked(http.post).mockRejectedValueOnce(new ApiError("Verification required", 403, body));
  const dialog = await confirmRemoval();
  fireEvent.click(dialog.getByRole("button", { name: "Verify with a passkey" }));
  const message = "This session was verified with a password only. Verify with a passkey, then try again.";
  expect((await screen.findAllByText(message)).length).toBeGreaterThan(0);
  expect(screen.getByText(key.name)).toBeInTheDocument();
  expect(signOut).not.toHaveBeenCalled();
});
it("keeps the reader session when the password candidate cannot satisfy current server policy", async () => {
  const dialog = await confirmRemoval(true);
  vi.mocked(http.get).mockResolvedValueOnce({ verification_required: true });
  fireEvent.change(dialog.getByLabelText("Current password"), { target: { value: "fixture" } });
  fireEvent.click(dialog.getByRole("button", { name: "Continue" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent("Verify with a passkey, then try again.");
  expect(updateCurrentUser).toHaveBeenCalledTimes(1); // Only the copy of the original session.
  expect(auth.currentUser).not.toBe(fixture);
  expect(reauthenticateWithCredential).toHaveBeenCalledWith(fixture, expect.anything());
  expect(http.post).not.toHaveBeenCalled();
});

it("uses a separate password proof for native enrollment after passkey authorization", async () => {
  vi.mocked(http.get).mockResolvedValue({ passkeys: [key], totp: [], totp_enabled: true });
  vi.mocked(http.post).mockResolvedValue({ id: "ticket" });
  fixture.getIdTokenResult.mockResolvedValue({ signInProvider: "custom" });
  vi.mocked(beginTotpEnrollment).mockRejectedValueOnce(new Error("Fixture enrollment unavailable"));
  render(<AccountSecuritySettings />);
  fireEvent.click(await screen.findByRole("button", { name: "Add authenticator app" }));
  fireEvent.click(await screen.findByRole("button", { name: "Verify with a passkey" }));
  fireEvent.change(await screen.findByLabelText("Current password"), { target: { value: "fixture" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Fixture enrollment unavailable");
  expect(http.post).toHaveBeenCalledExactlyOnceWith("/api/auth/security/totp/enrollment/start", {}, { retry: false });
  expect(beginTotpEnrollment).toHaveBeenCalledExactlyOnceWith(fixture);
  expect(updateCurrentUser).toHaveBeenCalledTimes(1);
  expect(auth.currentUser).not.toBe(fixture);
});
