import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import McpSettings from "./McpSettings";
import { SettingsPagePresentation } from "./settings/SettingsSurface";
const mocks = vi.hoisted(() => ({ fetch: vi.fn(), permissions: vi.fn(), toast: vi.fn() }));
vi.mock("@/lib/mcpApi", () => ({ fetchMcpStatus: mocks.fetch, setMcpConnectionPermissions: mocks.permissions, setMcpEnabled: vi.fn(), revokeMcpConnection: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
const rights = ["settings", "ai_actions"];
beforeEach(() => {
  vi.resetAllMocks();
  mocks.fetch.mockResolvedValue({ enabled: true, endpoint: "https://api-app.goodbrief.co/mcp", usage: { calls_30d: 1 }, connections: [{ id: "connection-1", client_name: "ChatGPT", scope: "articles:read", created_at: "2026-11-10", last_used_at: null, write_permissions: rights }] });
});
afterEach(cleanup);
const open = () => render(<SettingsPagePresentation><McpSettings open onClose={vi.fn()} /></SettingsPagePresentation>);
describe("MCP existing connection read consent", () => {
  it("shows settings-read off even with editing on; explicit grant updates its badge and preserves rights", async () => {
    mocks.permissions.mockResolvedValue({ id: "connection-1", scope: "articles:read settings:read", write_permissions: rights });
    open();
    const toggle = await screen.findByRole("switch", { name: "Settings read access for ChatGPT" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("switch", { name: "Personal settings editing for ChatGPT" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    await waitFor(() => expect(mocks.permissions).toHaveBeenCalledWith("connection-1", undefined, true));
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    expect(screen.getAllByText("Settings, notifications & usage")).toHaveLength(2);
    mocks.permissions.mockResolvedValue({ id: "connection-1", scope: "articles:read", write_permissions: rights });
    fireEvent.click(toggle);
    await waitFor(() => expect(mocks.permissions).toHaveBeenLastCalledWith("connection-1", undefined, false));
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
    expect(screen.getAllByText("Settings, notifications & usage")).toHaveLength(1);
  });
  it("retains server consent after a failed save and disables all controls while saving", async () => {
    let reject!: (error: Error) => void;
    mocks.permissions.mockReturnValue(new Promise((_resolve, fail) => { reject = fail; }));
    open();
    const toggle = await screen.findByRole("switch", { name: "Settings read access for ChatGPT" });
    fireEvent.click(toggle);
    for (const control of screen.getAllByRole("switch")) expect(control).toBeDisabled();
    reject(new Error("Save failed"));
    await waitFor(() => expect(toggle).not.toBeDisabled());
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Permission update failed", variant: "destructive" }));
  });
});
