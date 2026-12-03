import { createContext, useContext, type ComponentProps, type ReactNode } from "react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";

const PageContext = createContext(false);
export function SettingsPagePresentation({ children }: { children: ReactNode }) {
  return <PageContext.Provider value>{children}</PageContext.Provider>;
}
export function useSettingsSurface() {
  const embedded = useContext(PageContext);
  return {
    embedded,
    outer: embedded ? "flex min-h-0 min-w-0 w-full flex-1 flex-col" : "fixed inset-0 z-50 bg-foreground/40 backdrop-blur-sm flex items-end sm:items-center justify-center",
    inner: (modal: string) => embedded ? "flex min-h-0 min-w-0 w-full flex-1 flex-col bg-background" : modal,
  };
}
// Opt-in presentation only. Nested confirmations/reauthentication retain their
// real dialogs, focus traps and security flows.
export function SettingsDialog(props: ComponentProps<typeof Dialog>) {
  return useContext(PageContext) ? <>{props.children}</> : <Dialog {...props} />;
}
export function SettingsDialogContent(props: ComponentProps<typeof DialogContent>) {
  return useContext(PageContext) ? <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">{props.children}</section> : <DialogContent {...props} />;
}
export function SettingsDialogTitle(props: ComponentProps<typeof DialogTitle>) {
  return useContext(PageContext) ? <h2 className={props.className}>{props.children}</h2> : <DialogTitle {...props} />;
}
export function SettingsDialogDescription(props: ComponentProps<typeof DialogDescription>) {
  return useContext(PageContext) ? <p className={props.className}>{props.children}</p> : <DialogDescription {...props} />;
}
