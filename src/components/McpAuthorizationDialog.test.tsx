import { fireEvent, render, screen, waitFor, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import McpAuthorizationDialog from "./McpAuthorizationDialog";
const mocks=vi.hoisted(()=>({get:vi.fn(),answer:vi.fn()}));
vi.mock("@/lib/mcpApi",()=>({fetchMcpAuthorization:mocks.get,answerMcpAuthorization:mocks.answer}));
const request={request_id:"request-1",client_name:"Cursor",scopes:["articles:read"],available_settings_read:true,available_write_permissions:["delivery","sources","library","stories","ai_actions"],expires_at:"2099-01-01"};
beforeEach(()=>{vi.resetAllMocks();mocks.get.mockResolvedValue(request);mocks.answer.mockRejectedValue(new Error("Retry approval"));});
afterEach(cleanup);
describe("MCP approval permissions",()=>{
  it("shows all categories off by default and approves read-only explicitly",async()=>{
    render(<McpAuthorizationDialog requestId="request-1" />);
    expect(await screen.findAllByRole("switch")).toHaveLength(6);
    for(const toggle of screen.getAllByRole("switch"))expect(toggle).toHaveAttribute("aria-checked","false");
    fireEvent.click(screen.getByRole("button",{name:"Allow selected access"}));
    await waitFor(()=>expect(mocks.answer).toHaveBeenCalledWith("request-1",true,[],false));
  });
  it("submits only selected categories and preserves choices after a failed save",async()=>{
    render(<McpAuthorizationDialog requestId="request-1" />);
    fireEvent.click(await screen.findByRole("switch",{name:"Deliver Agent News editing for Cursor"}));
    fireEvent.click(screen.getByRole("switch",{name:"Sources editing for Cursor"}));
    fireEvent.click(screen.getByRole("button",{name:"Allow selected access"}));
    await screen.findByRole("alert");
    expect(mocks.answer).toHaveBeenCalledWith("request-1",true,["delivery","sources"],false);
    expect(screen.getByRole("switch",{name:"Sources editing for Cursor"})).toHaveAttribute("aria-checked","true");
  });
  it("denial grants no selected rights and controls cannot change during submission",async()=>{
    mocks.answer.mockReturnValue(new Promise(()=>{}));
    render(<McpAuthorizationDialog requestId="request-1" />);
    fireEvent.click(await screen.findByRole("switch",{name:"Deliver Agent News editing for Cursor"}));
    fireEvent.click(screen.getByRole("button",{name:"Deny"}));
    expect(mocks.answer).toHaveBeenCalledWith("request-1",false,[],false);
    for(const toggle of screen.getAllByRole("switch"))expect(toggle).toBeDisabled();
  });
  it("resets choices when the authorization request changes",async()=>{
    const view=render(<McpAuthorizationDialog requestId="request-1" />);
    fireEvent.click(await screen.findByRole("switch",{name:"Sources editing for Cursor"}));
    mocks.get.mockResolvedValue({...request,request_id:"request-2",client_name:"Claude"});
    view.rerender(<McpAuthorizationDialog requestId="request-2" />);
    expect(await screen.findByRole("switch",{name:"Sources editing for Claude"})).toHaveAttribute("aria-checked","false");
  });
  it("Escape denies access rather than approving selected rights",async()=>{
    mocks.answer.mockReturnValue(new Promise(()=>{}));
    render(<McpAuthorizationDialog requestId="request-1" />);
    fireEvent.click(await screen.findByRole("switch",{name:"Sources editing for Cursor"}));
    fireEvent.keyDown(document,{key:"Escape"});
    expect(mocks.answer).toHaveBeenCalledWith("request-1",false,[],false);
    fireEvent.keyDown(document,{key:"Escape"});
    expect(mocks.answer).toHaveBeenCalledTimes(1);
  });
  it("does not offer write categories when an older server does not advertise consent support",async()=>{
    mocks.get.mockResolvedValue({...request,available_write_permissions:undefined,available_settings_read:undefined});
    render(<McpAuthorizationDialog requestId="request-1" />);
    await screen.findByText("Requested read access");
    expect(screen.queryAllByRole("switch")).toHaveLength(0);
  });
  it("offers optional settings-read even if not requested, without duplicate scope text", async () => {
    mocks.get.mockResolvedValue({ ...request, scopes: ["articles:read", "settings:read"] });
    render(<McpAuthorizationDialog requestId="request-1" />);
    const toggle = await screen.findByRole("switch", { name: "Settings read access for Cursor" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: "Allow selected access" }));
    await waitFor(() => expect(mocks.answer).toHaveBeenCalledWith("request-1", true, [], true));
    expect(screen.getAllByText("Settings, notifications & usage")).toHaveLength(1);
  });
  it("labels the client name as client-provided and warns that agents read untrusted content", async () => {
    render(<McpAuthorizationDialog requestId="request-1" />);
    expect(await screen.findByText("Client-provided name")).toBeInTheDocument();
    expect(screen.getByText(/untrusted third-party content/i)).toBeInTheDocument();
  });
});
