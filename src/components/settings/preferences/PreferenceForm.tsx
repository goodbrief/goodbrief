import { fetchProfile } from "@/lib/profileApi";
import { preferencePatch, rebaseRecapPatch, sharedRecapGroups } from "@/lib/preferencePatch";
import { useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { saveUserPreferences, type UserPreferences, type AISettingsDefaults } from "@/lib/preferencesApi";
import SettingsSectionBody from "../SettingsSectionBody";

export type EditorData = { prefs: UserPreferences; defaults: AISettingsDefaults };

export default function PreferenceForm({ draft, initial = draft, children, onSaved }: {
  draft: UserPreferences; initial?: UserPreferences; children: ReactNode; onSaved?: () => void;
}) {
  const baseline = useRef(initial);
  const pending = useRef(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const patch = preferencePatch(baseline.current, draft);
  async function save() {
    if (pending.current) return;
    pending.current = true;
    setSaving(true); setMessage("");
    try {
      const changes = sharedRecapGroups.some(key => patch[key])
        ? rebaseRecapPatch(patch, baseline.current, (await fetchProfile()).preferences)
        : patch;
      await saveUserPreferences(changes);
      baseline.current = draft;
      setMessage("Saved"); onSaved?.();
    } catch { setMessage("Could not save your changes. Please try again."); }
    finally { pending.current = false; setSaving(false); }
  }
  return <><SettingsSectionBody><fieldset className="min-w-0 space-y-4" disabled={saving}>{children}</fieldset></SettingsSectionBody>
    <footer className="flex shrink-0 items-center justify-end gap-3 border-t px-4 py-3">
      <span role="status" className="text-sm">{message}</span>
      <Button onClick={save} disabled={saving || !Object.keys(patch).length}>{saving ? "Saving…" : "Save Changes"}</Button>
    </footer></>;
}
