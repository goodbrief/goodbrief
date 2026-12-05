import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
const state = vi.hoisted(() => ({ get: vi.fn(), passkey: vi.fn() }));
vi.mock("firebase/auth", () => ({ onIdTokenChanged: (_auth: unknown, callback: () => void) => { callback(); return () => {}; } }));
vi.mock("@/lib/firebase-auth", () => ({ auth: {} }));
vi.mock("@/lib/http", () => ({ http: { get: state.get }, ApiError: class extends Error {} }));
vi.mock("@/lib/passkeys", () => ({ passkeysSupported: () => true, signInWithPasskey: state.passkey }));
import AccountSecurityGate from "./AccountSecurityGate";
afterEach(cleanup);
beforeEach(() => vi.clearAllMocks());
const gate = () => render(<AccountSecurityGate userId="alice" emailVerified signOut={vi.fn()}><div>Private application</div></AccountSecurityGate>);
describe("account security gate", () => {
  it("uses the normal loading view while keeping account content unmounted", async () => {
    let accept!: (value: { verification_required: boolean }) => void;
    state.get.mockReturnValue(new Promise((resolve) => { accept = resolve; }));
    gate();
    expect(screen.getByRole("status", { name: "Loading GoodBrief" })).toBeInTheDocument();
    expect(screen.queryByText("Checking account security…")).not.toBeInTheDocument();
    expect(screen.queryByText("Private application")).not.toBeInTheDocument();
    await act(async () => { accept({ verification_required: false }); });
    expect(screen.getByText("Private application")).toBeInTheDocument();
  });
  it("does not let a late session response override a protected request's MFA denial", async () => {
    let accept!: (value: { verification_required: boolean; totp_available: boolean }) => void;
    state.get.mockReturnValue(new Promise((resolve) => { accept = resolve; }));
    gate();
    act(() => { window.dispatchEvent(new Event("goodbrief:mfa-required")); });
    await act(async () => { accept({ verification_required: false, totp_available: true }); });
    expect(screen.getByText(/password and authenticator app/)).toBeInTheDocument();
    expect(screen.getByText("Verify it’s you")).toBeInTheDocument();
    expect(screen.queryByText("Private application")).not.toBeInTheDocument();
  });
  it("does not render account data before the server accepts verification", async () => {
    state.get.mockResolvedValue({ verification_required: true }); gate();
    expect(screen.queryByText("Private application")).not.toBeInTheDocument();
    expect(await screen.findByText("Verify it’s you")).toBeInTheDocument();
    expect(screen.queryByText("Private application")).not.toBeInTheDocument();
  });
  it.each([false, true])("offers recovery methods for totp_available=%s", async available => {
    state.get.mockResolvedValue({ verification_required: true, totp_available: available });
    gate();
    expect(await screen.findByText(/phone or QR code/)).toBeInTheDocument();
    expect(!!screen.queryByText(/password and authenticator app/)).toBe(available);
    expect(screen.getByText(/contact your operator/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Lost passkey recovery" }).getAttribute("href")).toMatch(/\/self-host\/lost-passkey-recovery\/$/);
  });
  it("directs an authenticator-only account to its enrolled method", async () => {
    state.get.mockResolvedValue({ verification_required: true, passkey_available: false, totp_available: true });
    gate();
    expect(await screen.findByText(/password and authenticator app/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Verify with a passkey" })).not.toBeInTheDocument();
  });
  it("fails closed on an outage and lets the user retry", async () => {
    state.get.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ verification_required: false }); gate();
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText("Private application")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Private application")).toBeInTheDocument();
  });
  it("handles a failed passkey without exposing the application", async () => {
    state.get.mockResolvedValue({ verification_required: true }); state.passkey.mockRejectedValue(new Error("Cancelled")); gate();
    fireEvent.click(await screen.findByRole("button", { name: "Verify with a passkey" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Cancelled");
    expect(screen.queryByText("Private application")).not.toBeInTheDocument();
    expect(state.passkey).toHaveBeenCalledWith(true);
  });
});
