import { Settings2 } from "lucide-react";
import { Switch } from "@/components/ui/switch";

export default function McpSettingsReadControl({ checked, disabled, onChange, clientName }: {
  checked: boolean; disabled?: boolean; onChange: (enabled: boolean) => void; clientName: string;
}) {
  return <div className="flex items-center gap-3 py-3">
    <Settings2 className={`w-4 h-4 flex-shrink-0 ${checked ? "text-primary" : "text-muted-foreground"}`} />
    <div className="min-w-0 flex-1">
      <p className="text-sm font-medium">Settings, notifications &amp; usage</p>
      <p className="text-xs text-muted-foreground leading-relaxed">Read non-secret settings, prompt history, notifications and AI usage. Editing requires separate rights below. Never API keys or admin controls.</p>
    </div>
    <Switch checked={checked} disabled={disabled} onCheckedChange={onChange} aria-label={`Settings read access for ${clientName}`} />
  </div>;
}
