import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Modal } from "./modal";
import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import { AlertDialog, AlertDialogContent, AlertDialogTitle, AlertDialogCancel, AlertDialogAction } from "./alert-dialog";
import ResetPasswordDialog from "../ResetPasswordDialog";
vi.mock("@/lib/auth",()=>({updatePassword:vi.fn()}));
afterEach(cleanup);
const escape = (target: Element | Document | Window = document, extra = {}) => fireEvent.keyDown(target, { key: "Escape", ...extra });
function Page({ close }: { close: () => void }) { useEscapeKey(close); return null; }
describe("one modal dismissal system", () => {
  it("closes only the top custom layer, not its parent or page", () => {
    const parent = vi.fn(), child = vi.fn(), page = vi.fn();
    render(<><Page close={page} /><Modal label="Parent" onClose={parent}><div><button>Parent action</button>
      <Modal label="Child" onClose={child}><div><button>Child action</button></div></Modal>
    </div></Modal></>);
    escape(); expect(child).toHaveBeenCalledOnce(); expect(parent).not.toHaveBeenCalled(); expect(page).not.toHaveBeenCalled();
  });
  it.each([true, false])("coordinates custom and library dialogs in either nesting order (%s)", customChild => {
    const parent = vi.fn(), child = vi.fn();
    const inner = customChild ? <Modal label="Child" onClose={child}><div><button>Child</button></div></Modal>
      : <Dialog open onOpenChange={open => { if (!open) child(); }}><DialogContent><DialogTitle>Child</DialogTitle><button>Child</button></DialogContent></Dialog>;
    render(customChild ? <Dialog open onOpenChange={open => { if (!open) parent(); }}><DialogContent><DialogTitle>Parent</DialogTitle>{inner}</DialogContent></Dialog>
      : <Modal label="Parent" onClose={parent}><div><button>Parent</button>{inner}</div></Modal>);
    escape(); expect(child).toHaveBeenCalledOnce(); expect(parent).not.toHaveBeenCalled();
  });
  it("does not dismiss a busy child or the layer behind it", () => {
    const parent=vi.fn(), child=vi.fn();
    render(<Modal label="Parent" onClose={parent}><div><Modal label="Saving" onClose={child} closeDisabled><div><button>Saving</button></div></Modal></div></Modal>);
    escape(); expect(parent).not.toHaveBeenCalled(); expect(child).not.toHaveBeenCalled();
  });
  it("allows an inline edit to consume Escape before closing its modal", () => {
    const close=vi.fn(), cancel=vi.fn();
    render(<Modal label="Editor" onClose={close}><div><input aria-label="Inline edit" onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancel(); }
    }} /></div></Modal>);
    escape(screen.getByRole("textbox")); expect(cancel).toHaveBeenCalledOnce(); expect(close).not.toHaveBeenCalled();
    escape(); expect(close).toHaveBeenCalledOnce();
  });
  it("ignores held Escape and composition events", () => {
    const close=vi.fn(); render(<Modal label="Preview" onClose={close}><div><button>Action</button></div></Modal>);
    escape(document, { repeat: true }); escape(document, { isComposing: true }); expect(close).not.toHaveBeenCalled();
    escape(); expect(close).toHaveBeenCalledOnce();
  });
  it("does not turn a mandatory flow into an acknowledgement or success action", () => {
    const page=vi.fn(); render(<><Page close={page}/><Modal label="Required reset"><div><button>Update password</button></div></Modal></>);
    escape(); expect(screen.getByRole("dialog", { name: "Required reset" })).toBeInTheDocument(); expect(page).not.toHaveBeenCalled();
  });
  it("does not trap or relabel embedded settings pages", () => {
    const close=vi.fn(); render(<Modal label="Settings" enabled={false} onClose={close}><section><button>Save page</button></section></Modal>);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(); escape(); expect(close).not.toHaveBeenCalled();
  });
  it("cancels a destructive confirmation without running its action or closing the parent", () => {
    const parent=vi.fn(),cancel=vi.fn(),remove=vi.fn();
    render(<Modal label="Manager" onClose={parent}><div><AlertDialog open onOpenChange={open=>{if(!open)cancel();}}>
      <AlertDialogContent><AlertDialogTitle>Delete?</AlertDialogTitle><AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction onClick={remove}>Delete</AlertDialogAction></AlertDialogContent>
    </AlertDialog></div></Modal>);
    escape(); expect(cancel).toHaveBeenCalledOnce(); expect(remove).not.toHaveBeenCalled(); expect(parent).not.toHaveBeenCalled();
  });
  it("never completes a mandatory password reset through Escape", () => {
    const done=vi.fn(); render(<ResetPasswordDialog open onDone={done}/>);
    escape(screen.getByPlaceholderText("New password"));
    expect(done).not.toHaveBeenCalled(); expect(screen.getByRole("button",{name:"Update Password"})).toBeInTheDocument();
  });
  it("restores focus to the opener after closing", async () => {
    function Harness() { const [open,setOpen]=useState(false); return <><button onClick={()=>setOpen(true)}>Open</button>
      {open&&<Modal label="Preview" onClose={()=>setOpen(false)}><div><button>Inside</button></div></Modal>}</>; }
    render(<Harness/>); const trigger=screen.getByRole("button", {name:"Open"}); trigger.focus(); fireEvent.click(trigger);
    await screen.findByRole("dialog", {name:"Preview"}); escape();
    await waitFor(()=>expect(trigger).toHaveFocus());
  });
});
