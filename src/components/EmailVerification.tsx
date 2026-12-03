import { useState, useEffect } from "react";
import { Mail, LogOut, Rss } from "lucide-react";
import { auth, sendEmailVerification } from "@/lib/firebase-auth";
import { useToast } from "@/hooks/use-toast";

export default function EmailVerification({
  onSignOut,
  onRefresh,
}: {
  onSignOut: () => void;
  onRefresh: () => void;
}) {
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const { toast } = useToast();

  // Poll every 5s + check on tab focus to detect verification
  useEffect(() => {
    const check = async () => {
      if (!auth.currentUser) return;
      await auth.currentUser.reload();
      if (auth.currentUser.emailVerified) onRefresh();
    };

    const interval = setInterval(check, 5000);
    const onFocus = () => check();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") check();
    });

    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", onFocus);
    };
  }, [onRefresh]);

  const handleResend = async () => {
    if (!auth.currentUser) return;
    setSending(true);
    try {
      await sendEmailVerification(auth.currentUser, {
        url: window.location.origin,
      });
      setSent(true);
      setTimeout(() => setSent(false), 30000);
    } catch {
      toast({ title: "Too many requests", description: "Please wait a moment before trying again.", variant: "destructive" });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="min-h-[100dvh] flex items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm text-center">
        <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-primary/10 mb-6">
          <Rss className="w-6 h-6 text-primary" />
        </div>

        <div className="inline-flex items-center justify-center w-10 h-10 rounded-full bg-blue-500/10 mb-4">
          <Mail className="w-5 h-5 text-blue-500" />
        </div>

        <h2 className="text-lg font-semibold mb-2">Verify Your Email</h2>
        <p className="text-sm text-muted-foreground mb-6">
          We sent a verification link to your email. Click it to continue.
        </p>

        <button
          onClick={handleResend}
          disabled={sending || sent}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors disabled:opacity-50"
        >
          {sent ? "Sent!" : sending ? "Sending..." : "Resend email"}
        </button>

        <button
          onClick={onSignOut}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors mt-4"
        >
          <LogOut className="w-4 h-4" /> Sign out
        </button>
      </div>
    </div>
  );
}
