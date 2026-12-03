import type { MultiFactorResolver } from "firebase/auth";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
const state = vi.hoisted(() => ({ verify: vi.fn() }));
vi.mock("@/lib/multiFactorAuth", () => ({ resolveTotp: state.verify, securityError: () => "Invalid code. Try again.", totpFactors: (resolver: MultiFactorResolver) => resolver.hints }));
import TotpChallenge from "./TotpChallenge";
afterEach(() => { cleanup(); vi.clearAllMocks(); });
describe("authenticator verification", () => {
  it("does not continue after an invalid code, and supports retry with the selected factor", async () => {
    state.verify.mockRejectedValueOnce(new Error("invalid")).mockResolvedValueOnce({});
    const verified = vi.fn(), resolver: MultiFactorResolver = { session: {}, resolveSignIn: vi.fn(), hints: [
      { uid: "first", displayName: "Phone", factorId: "totp", enrollmentTime: "" },
      { uid: "backup", displayName: "Backup", factorId: "totp", enrollmentTime: "" },
    ] };
    render(<TotpChallenge resolver={resolver} onVerified={verified} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Authenticator app"), { target: { value: "backup" } });
    fireEvent.change(screen.getByLabelText("Authenticator code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid code");
    expect(verified).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Authenticator code")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("Authenticator code"), { target: { value: "654321" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
    await waitFor(() => expect(verified).toHaveBeenCalledOnce());
    expect(state.verify).toHaveBeenLastCalledWith(resolver, "backup", "654321");
  });
  it("keeps unsupported-factor accounts blocked and offers cancellation", () => {
    const verified = vi.fn(), cancel = vi.fn();
    render(<TotpChallenge resolver={{ hints: [], session: {}, resolveSignIn: vi.fn() }} onVerified={verified} onCancel={cancel} />);
    expect(screen.getByRole("alert")).toHaveTextContent("unsupported");
    expect(screen.getByRole("button", { name: "Verify code" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cancel).toHaveBeenCalledOnce(); expect(verified).not.toHaveBeenCalled();
  });
});
