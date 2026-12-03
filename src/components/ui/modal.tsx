import * as React from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { cn } from "@/lib/utils";

/** Existing custom layouts, shared Radix dismissal/focus/scroll-lock machinery.
 * All portals use the same z level, so activation order matches dismissal order.
 * Omitting onClose deliberately makes mandatory flows non-dismissible. */
export function Modal({ label, children, onClose, closeDisabled = false, enabled = true }: {
  label: string;
  children: React.ReactElement<{ className?: string; children?: React.ReactNode }>;
  onClose?: () => void;
  closeDisabled?: boolean;
  enabled?: boolean;
}) {
  const content = React.useRef<HTMLDivElement>(null);
  const opener = React.useRef<HTMLElement | null>(typeof document === "undefined" ? null : document.activeElement as HTMLElement);
  const pendingEscape = React.useRef(new WeakSet<KeyboardEvent>());
  React.useEffect(() => {
    if (!enabled) return;
    // Radix identifies the top layer during capture. Wait for bubbling so an
    // inline editor can cancel its edit and stopPropagation before we dismiss.
    const dismiss = (event: KeyboardEvent) => {
      if (!pendingEscape.current.delete(event)) return;
      event.stopPropagation();
      onClose?.();
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [enabled, onClose]);
  if (!enabled) return children; // Settings workspace pages are not modal layers.
  return <Dialog.Root open onOpenChange={open => { if (!open && !closeDisabled) onClose?.(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50" />
      <Dialog.Content asChild ref={content} aria-describedby={undefined}
        onInteractOutside={event => event.preventDefault()}
        onEscapeKeyDown={event => {
          event.preventDefault();
          if (onClose && !closeDisabled && !event.repeat && !event.isComposing) pendingEscape.current.add(event);
        }}
        onOpenAutoFocus={() => {
          const active = document.activeElement;
          if (active instanceof HTMLElement && !content.current?.contains(active)) opener.current = active;
        }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
        }}>
        {React.cloneElement(children, { className: cn(children.props.className, "!z-50") },
          <Dialog.Title className="sr-only">{label}</Dialog.Title>, children.props.children)}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
