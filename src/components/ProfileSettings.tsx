import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import { saveUserPreferences } from "@/lib/preferencesApi";
import { scheduleTimeZone } from "@/lib/scheduleTimeZone";
import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import SettingsSectionBody from "./settings/SettingsSectionBody";
import SettingsSectionHeader from "./settings/SettingsSectionHeader";
import { useSettingsSurface } from "./settings/SettingsSurface";
import { useState, useEffect, useMemo } from "react";
import { Save, Check, Eye, EyeOff, User, Lock, Trash2, AlertTriangle, Loader2 } from "lucide-react";
import { getCurrentUser, updatePassword } from "@/lib/auth";
import { useReauthentication } from "@/components/ReauthenticationDialog";
import AccountSecuritySettings from "@/components/AccountSecuritySettings";
import { duringSecurityChange } from "@/lib/securityFlow";
import { http } from "@/lib/http";
import { useToast } from "@/hooks/use-toast";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

interface Props {
  section?: string;
  open: boolean;
  onClose: () => void;
  onBack?: () => void;
  onAccountDeleted: () => Promise<void>;
}

export default function ProfileSettings({ open, onClose, onBack, onAccountDeleted, section }: Props) {
  const { onSave } = useReaderTimeZone();
  const [zone, setZone] = useState("");
  const [originalZone, setOriginalZone] = useState("");
  const [savingZone, setSavingZone] = useState(false);
  const supported = (Intl as typeof Intl & { supportedValuesOf?: (key: "timeZone") => string[] }).supportedValuesOf;
  const zones = useMemo(() => supported ? [...new Set([...(originalZone ? [originalZone] : []), "UTC", ...supported("timeZone")])].sort() : null, [originalZone, supported]);

  const surface = useSettingsSurface();
  const { toast } = useToast();
  const { reauthenticate, dialog: reauthenticationDialog } = useReauthentication();
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNew, setShowNew] = useState(false);
  const [loading, setLoading] = useState(true);
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [savedProfile, setSavedProfile] = useState(false);
  const [savedPassword, setSavedPassword] = useState(false);
  const [deleteStep, setDeleteStep] = useState<0 | 1 | 2>(0);
  const [deleteEmail, setDeleteEmail] = useState("");
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setDeleteStep(0);
    setDeleteEmail("");
    setEmail(getCurrentUser()?.email ?? "");
    http.get<{ display_name: string | null; preferences?: { time_zone?: string | null } }>("/api/auth/profile")
      .then((profile) => {
        setDisplayName(profile?.display_name ?? "");
        setZone(profile.preferences?.time_zone || "");
        setOriginalZone(profile.preferences?.time_zone || "");
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [open]);

  const saveZone = async () => {
    setSavingZone(true);
    try {
      await saveUserPreferences({ time_zone: zone || null });
      setOriginalZone(zone);
      onSave(zone || null);
      toast({ title: "Time zone saved" });
    } catch (err) {
      toast({ title: "Could not save time zone", description: errorMessage(err), variant: "destructive" });
    } finally {
      setSavingZone(false);
    }
  };

  const handleSaveProfile = async () => {
    setSavingProfile(true);
    try {
      const user = getCurrentUser();
      if (!user) throw new Error("Not authenticated");
      // PATCH /api/auth/profile only allows display_name; user_id comes from auth.
      await http.patch("/api/auth/profile", { display_name: displayName.trim() });
      setSavedProfile(true);
      setTimeout(() => setSavedProfile(false), 2000);
      toast({ title: "Profile updated" });
    } catch (err: unknown) {
      toast({ title: "Failed to save", description: errorMessage(err), variant: "destructive" });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSavePassword = async () => {
    if (newPassword !== confirmPassword) {
      toast({ title: "Passwords don't match", variant: "destructive" });
      return;
    }
    if (newPassword.length < 6) {
      toast({ title: "Password must be at least 6 characters", variant: "destructive" });
      return;
    }
    setSavingPassword(true);
    try {
      // Re-authenticate first (Firebase requires a recent login for password changes)
      await duringSecurityChange(async () => {
        await reauthenticate();
        const { error } = await updatePassword(newPassword);
        if (error) throw error;
      });
      setNewPassword("");
      setConfirmPassword("");
      setSavedPassword(true);
      setTimeout(() => setSavedPassword(false), 2000);
      toast({ title: "Password changed" });
    } catch (err: unknown) {
      toast({ title: "Failed to change password", description: errorMessage(err), variant: "destructive" });
    } finally {
      setSavingPassword(false);
    }
  };

  const handleDeleteAccount = async () => {
    setDeleting(true);
    try {
      await duringSecurityChange(async () => {
        await reauthenticate();
        await http.post("/api/auth/delete-account", {
          email: deleteEmail.trim(), confirmation: "DELETE MY ACCOUNT",
        }, { timeoutMs: 120_000 });
        await onAccountDeleted();
      });
      setDeleteStep(0);
      toast({ title: "Account deleted", description: "Your GoodBrief data has been removed." });
    } catch (err: unknown) {
      toast({ title: "Account was not deleted", description: errorMessage(err), variant: "destructive" });
    } finally {
      setDeleting(false);
    }
  };

  if (!open) return null;

  return (
    <Modal label="Profile and security" onClose={onClose} enabled={!surface.embedded}><div className={surface.outer}>
      <div className={surface.inner("bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-md max-h-[85vh] flex flex-col safe-bottom shadow-xl")}>
        {/* Header */}
        <SettingsSectionHeader title="Profile & security" onBack={onBack} onClose={onClose} />

        <SettingsSectionBody className="space-y-6">
          {loading ? (
            <div className="flex items-center justify-center py-8">
              <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : (
            <>
              {(!section || section === "profile") && <>
              <div className="space-y-3">
                <div className="flex items-center gap-2 mb-1">
                  <User className="w-4 h-4 text-muted-foreground" />
                  <span className="text-sm font-semibold text-foreground">Profile</span>
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground block mb-1.5">Display Name</label>
                  <input
                    type="text"
                    value={displayName}
                    onChange={e => setDisplayName(e.target.value)}
                    placeholder="Your name"
                    className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary"
                  />
                </div>
                <button
                  onClick={handleSaveProfile}
                  disabled={savingProfile}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors disabled:opacity-50"
                >
                  {savedProfile ? <Check className="w-4 h-4" /> : <Save className="w-4 h-4" />}
                  {savedProfile ? "Saved!" : savingProfile ? "Saving…" : "Save Profile"}
                </button>
              </div>

              <div className="border-t border-border" />

              <div className="space-y-2">
                <label htmlFor="profile-time-zone" className="block text-sm font-semibold">Time zone</label>
                {zones ? <select id="profile-time-zone" value={zone} disabled={savingZone} onChange={e => setZone(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm">
                  <option value="">Installation default ({scheduleTimeZone})</option>
                  {zones.map(name => <option key={name} value={name}>{name}</option>)}
                </select> : <input id="profile-time-zone" value={zone} disabled={savingZone} onChange={e => setZone(e.target.value)}
                  placeholder={`Installation default (${scheduleTimeZone})`} className="w-full rounded-lg border px-3 py-2 text-sm" />}
                <button type="button" disabled={savingZone || originalZone === zone} onClick={saveZone}
                  className="rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50">Save time zone</button>
              </div>

              </>}
              {(!section || section === "security") && <AccountSecuritySettings />}

              <div className="border-t border-border" />

              {(!section || section === "sign-in") && <>
                <div>
                  <label className="text-xs font-medium text-muted-foreground block mb-1.5">Email</label>
                  <input
                    type="email"
                    value={email}
                    disabled
                    className="w-full text-sm bg-secondary/50 rounded-lg px-3 py-2.5 outline-none text-muted-foreground cursor-not-allowed"
                  />
                </div>

              <div className="space-y-3">
                <div className="flex items-center gap-2 mb-1">
                  <Lock className="w-4 h-4 text-muted-foreground" />
                  <span className="text-sm font-semibold text-foreground">Change Password</span>
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground block mb-1.5">New Password</label>
                  <div className="relative">
                    <input
                      type={showNew ? "text" : "password"}
                      value={newPassword}
                      onChange={e => setNewPassword(e.target.value)}
                      placeholder="At least 6 characters"
                      className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 pr-10 outline-none ring-1 ring-transparent focus:ring-primary"
                    />
                    {newPassword && (
                      <button onClick={() => setShowNew(!showNew)} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-background/50">
                        {showNew ? <EyeOff className="w-4 h-4 text-muted-foreground" /> : <Eye className="w-4 h-4 text-muted-foreground" />}
                      </button>
                    )}
                  </div>
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground block mb-1.5">Confirm New Password</label>
                  <input
                    type="password"
                    value={confirmPassword}
                    onChange={e => setConfirmPassword(e.target.value)}
                    placeholder="Repeat new password"
                    className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary"
                  />
                </div>
                <button
                  onClick={handleSavePassword}
                  disabled={savingPassword || !newPassword || !confirmPassword}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors disabled:opacity-50"
                >
                  {savedPassword ? <Check className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
                  {savedPassword ? "Changed!" : savingPassword ? "Updating…" : "Change Password"}
                </button>
              </div>

              <div className="border-t border-border" />

              </>}
              {(!section || section === "security") && <div id="delete-account" className="space-y-3 rounded-xl border border-destructive/30 bg-destructive/[0.035] p-4">
                <div className="flex items-start gap-3">
                  <div className="mt-0.5 rounded-full bg-destructive/10 p-2">
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-foreground">Delete account</p>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      Permanently remove your feeds, articles, recaps, transcripts, AI connections, settings, and uploaded files.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setDeleteStep(1)}
                  className="w-full rounded-lg border border-destructive/40 px-4 py-2.5 text-sm font-medium text-destructive transition-colors hover:bg-destructive hover:text-destructive-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive"
                >
                  Delete account…
                </button>
              </div>}
            </>
          )}
        </SettingsSectionBody>
      </div>

      {reauthenticationDialog}

      <AlertDialog open={deleteStep === 1} onOpenChange={(next) => !next && setDeleteStep(0)}>
        <AlertDialogContent className="max-w-md">
          <AlertDialogHeader>
            <div className="mb-1 flex items-center gap-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-destructive/10 text-destructive">
                <AlertTriangle className="h-5 w-5" />
              </span>
              <span className="text-xs font-semibold uppercase tracking-[0.16em] text-destructive">Confirmation 1 of 2</span>
            </div>
            <AlertDialogTitle>Delete your GoodBrief account?</AlertDialogTitle>
            <AlertDialogDescription className="space-y-3 text-left leading-relaxed">
              <span className="block">This permanently deletes your active account and all user-owned content. You will lose access immediately.</span>
              <span className="block font-medium text-foreground">This action cannot be undone from GoodBrief.</span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setDeleteStep(0)}>Keep account</AlertDialogCancel>
            <button
              type="button"
              onClick={() => setDeleteStep(2)}
              className="inline-flex h-10 items-center justify-center rounded-md bg-destructive px-4 text-sm font-medium text-destructive-foreground hover:bg-destructive/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive"
            >
              Continue
            </button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={deleteStep === 2} onOpenChange={(next) => !next && !deleting && setDeleteStep(0)}>
        <AlertDialogContent className="max-w-md">
          <AlertDialogHeader>
            <div className="mb-1 flex items-center gap-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-destructive text-destructive-foreground">
                <Trash2 className="h-4 w-4" />
              </span>
              <span className="text-xs font-semibold uppercase tracking-[0.16em] text-destructive">Confirmation 2 of 2</span>
            </div>
            <AlertDialogTitle>Confirm permanent deletion</AlertDialogTitle>
            <AlertDialogDescription className="text-left leading-relaxed">
              Confirm your email. GoodBrief will verify your identity before deleting anything.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-3">
            <div>
              <label htmlFor="delete-account-email" className="mb-1.5 block text-xs font-medium text-muted-foreground">Account email</label>
              <input
                id="delete-account-email"
                type="email"
                autoComplete="email"
                value={deleteEmail}
                onChange={(event) => setDeleteEmail(event.target.value)}
                placeholder={email}
                disabled={deleting}
                className="w-full rounded-lg bg-secondary px-3 py-2.5 text-sm outline-none ring-1 ring-transparent focus:ring-destructive disabled:opacity-60"
              />
            </div>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting} onClick={() => setDeleteStep(0)}>Cancel</AlertDialogCancel>
            <button
              type="button"
              onClick={handleDeleteAccount}
              disabled={deleting || deleteEmail.trim().toLowerCase() !== email.toLowerCase()}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-destructive px-4 text-sm font-medium text-destructive-foreground hover:bg-destructive/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive disabled:cursor-not-allowed disabled:opacity-40"
            >
              {deleting && <Loader2 className="h-4 w-4 animate-spin" />}
              {deleting ? "Deleting account…" : "Delete account permanently"}
            </button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div></Modal>
  );
}
