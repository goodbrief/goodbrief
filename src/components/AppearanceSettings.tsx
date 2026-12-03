import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import SettingsSectionBody from "./settings/SettingsSectionBody";
import SettingsSectionHeader from "./settings/SettingsSectionHeader";
import { useSettingsSurface } from "./settings/SettingsSurface";
import { useState, useEffect } from "react";
import { Check, Monitor, Sun, Moon } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { saveUserPreferences } from "@/lib/preferencesApi";
import { fetchAppearance, publishAppearance, type AppTheme, type ColorMode } from "@/lib/appearance";
import { getCurrentUser } from "@/lib/firebase-auth";


export const THEMES: { id: AppTheme; label: string; description: string; preview: { bg: string; primary: string; text: string; accent: string }; darkPreview?: { bg: string; primary: string; text: string } }[] = [
  {
    id: "standard",
    label: "Standard",
    description: "Warm parchment tones with an amber accent — the classic reader look",
    preview: { bg: "#f7f4ef", primary: "#d4622a", text: "#181c26", accent: "#2e8b78" },
    darkPreview: { bg: "#111520", primary: "#e07040", text: "#e8e2d8" },
  },
  {
    id: "bloomberg",
    label: "Bloomberg",
    description: "Dark navy terminal aesthetic with crisp amber highlights",
    preview: { bg: "#0a0e1a", primary: "#f0a500", text: "#e8e4dc", accent: "#f0a500" },
  },
  {
    id: "apple",
    label: "Apple",
    description: "Clean white surfaces with deep blue and SF-style precision",
    preview: { bg: "#f5f5f7", primary: "#0071e3", text: "#1d1d1f", accent: "#0071e3" },
  },
  {
    id: "swiss",
    label: "Swiss",
    description: "Stark grid design with black typography and editorial red — inspired by NZZ",
    preview: { bg: "#ffffff", primary: "#cc0000", text: "#111111", accent: "#cc0000" },
    darkPreview: { bg: "#111111", primary: "#e03030", text: "#ededed" },
  },
];

const COLOR_MODES: { id: ColorMode; label: string; icon: typeof Monitor }[] = [
  { id: "system", label: "System", icon: Monitor },
  { id: "light", label: "Light", icon: Sun },
  { id: "dark", label: "Dark", icon: Moon },
];

interface Props {
  open: boolean;
  onClose: () => void;
  onBack?: () => void;
}

export default function AppearanceSettings({ open, onClose, onBack }: Props) {
  const surface = useSettingsSurface();
  const { toast } = useToast();
  const [selected, setSelected] = useState<AppTheme>("standard");
  const [colorMode, setColorMode] = useState<ColorMode>("system");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    let active = true;
    fetchAppearance()
      .then(prefs => {
        if (!active) return;
        setSelected(prefs.theme);
        setColorMode(prefs.colorMode);
      })
      .catch(console.error)
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [open]);

  const handleSave = async () => {
    setSaving(true);
    const userId = getCurrentUser()?.uid;
    try {
      if (!userId) throw new Error("Not authenticated");
      await saveUserPreferences({ theme: selected, colorMode });
      if (getCurrentUser()?.uid !== userId) return;
      publishAppearance(userId, { theme: selected, colorMode });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      toast({ title: "Theme applied" });
    } catch (err: unknown) {
      toast({ title: "Failed to save", description: errorMessage(err), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  const isDarkPreview = colorMode === "dark";

  return (
    <Modal label="Appearance" onClose={onClose} enabled={!surface.embedded}><div className={surface.outer}>
      <div className={surface.inner("bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-md max-h-[85vh] flex flex-col safe-bottom shadow-xl")}>
        {/* Header */}
        <SettingsSectionHeader title="Appearance" onBack={onBack} onClose={onClose} />

        <SettingsSectionBody className="space-y-6">
          {loading ? (
            <div className="flex items-center justify-center py-8">
              <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : (
            <>
              {/* Color mode toggle */}
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">Color Mode</p>
                <div className="grid grid-cols-3 gap-2">
                  {COLOR_MODES.map(mode => {
                    const Icon = mode.icon;
                    const isActive = colorMode === mode.id;
                    return (
                      <button
                        key={mode.id}
                        onClick={() => setColorMode(mode.id)}
                        className={`flex flex-col items-center gap-1.5 px-3 py-2.5 rounded-xl border-2 transition-all ${
                          isActive ? "border-primary bg-primary/5" : "border-border bg-background hover:bg-secondary/40"
                        }`}
                      >
                        <Icon className={`w-4 h-4 ${isActive ? "text-primary" : "text-muted-foreground"}`} />
                        <span className={`text-xs font-medium ${isActive ? "text-primary" : "text-muted-foreground"}`}>{mode.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Theme picker */}
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">Theme</p>
                <p className="text-xs text-muted-foreground mb-3">Choose a visual style for the app. Your selection is saved to your profile.</p>
                <div className="space-y-3">
                  {THEMES.map(theme => {
                    const isActive = selected === theme.id;
                    const preview = (isDarkPreview && theme.darkPreview) ? theme.darkPreview : theme.preview;
                    const accentColor = theme.preview.accent;
                    return (
                      <button
                        key={theme.id}
                        onClick={() => setSelected(theme.id)}
                        className={`w-full flex items-center gap-4 px-4 py-3 rounded-xl border-2 transition-all text-left ${
                          isActive ? "border-primary bg-primary/5" : "border-border bg-background hover:bg-secondary/40"
                        }`}
                      >
                        {/* Mini color swatch */}
                        <div className="flex-shrink-0 w-12 h-12 rounded-lg overflow-hidden shadow-sm border border-border/50 flex flex-col">
                          <div className="flex-1" style={{ background: preview.bg }}>
                            <div className="h-2 w-full" style={{ background: preview.primary }} />
                            <div className="px-1.5 pt-1 space-y-0.5">
                              <div className="h-1 rounded-sm" style={{ background: preview.text, opacity: 0.8, width: "80%" }} />
                              <div className="h-1 rounded-sm" style={{ background: preview.text, opacity: 0.4, width: "60%" }} />
                              <div className="h-1 rounded-sm" style={{ background: accentColor, opacity: 0.7, width: "40%" }} />
                            </div>
                          </div>
                        </div>

                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold text-foreground">{theme.label}</p>
                          <p className="text-xs text-muted-foreground leading-snug mt-0.5">{theme.description}</p>
                        </div>

                        <div className={`flex-shrink-0 w-5 h-5 rounded-full border-2 flex items-center justify-center transition-all ${
                          isActive ? "border-primary bg-primary" : "border-border"
                        }`}>
                          {isActive && <Check className="w-3 h-3 text-primary-foreground" />}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </SettingsSectionBody>

        <div className="px-4 py-3 sm:px-6 border-t border-border flex-shrink-0 flex justify-end">
          <button
            onClick={handleSave}
            disabled={saving || loading}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors disabled:opacity-50"
          >
            {saved ? <Check className="w-4 h-4" /> : null}
            {saved ? "Applied!" : saving ? "Applying…" : "Apply Theme"}
          </button>
        </div>
      </div>
    </div></Modal>
  );
}
