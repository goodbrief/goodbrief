import { ArrowLeft, X } from "lucide-react";
import type { ReactNode } from "react";
import { SettingsDialogTitle, SettingsDialogDescription, useSettingsSurface } from "./SettingsSurface";

export default function SettingsSectionHeader({ title, description, onBack, onClose, children, dialogTitle = false }: {
  title: string; description?: string; onBack?: () => void; onClose: () => void;
  children?: ReactNode; dialogTitle?: boolean;
}) {
  const { embedded } = useSettingsSurface();
  // The workspace owns the one section heading/navigation row. Preserve real
  // section actions (e.g. admin period/refresh), not the former dialog chrome.
  if (embedded) return children ? <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-b border-border px-4 py-2 sm:px-6">{children}</div> : null;
  return <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 sm:px-6">
    <div className="flex min-w-0 items-center gap-2">{onBack && <button type="button" onClick={onBack} aria-label="Back to Settings" title="Back to Settings" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"><ArrowLeft className="h-4 w-4"/></button>}<div className="min-w-0">{dialogTitle ? <SettingsDialogTitle className="text-base font-semibold">{title}</SettingsDialogTitle> : <h2 className="text-base font-semibold">{title}</h2>}{description && (dialogTitle ? <SettingsDialogDescription className="mt-1 text-xs text-muted-foreground">{description}</SettingsDialogDescription> : <p className="mt-1 text-xs text-muted-foreground">{description}</p>)}</div></div>
    <div className="flex items-center gap-2">{children}<button type="button" onClick={onClose} aria-label="Close settings" title="Back to reading" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"><X className="h-4 w-4"/></button></div>
  </header>;
}
