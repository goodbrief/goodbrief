import { useEffect, useState } from "react";
import { Clock, LogOut, Rss } from "lucide-react";
import { getIdToken } from "@/lib/firebase-auth";

export default function PendingApproval({
  mailDisabled,
  onMailDisabled,
  onSignOut,
  onApproved,
}: {
  mailDisabled: boolean;
  onMailDisabled: (disabled: boolean) => void;
  onSignOut: () => void;
  onApproved: () => void;
}) {
  const [expired,setExpired]=useState(false);
  // Poll approval status every 5s + on tab focus
  useEffect(() => {
    if(expired) return;
    const check = async () => {
      try {
        const token = await getIdToken();
        if (!token) return;
        const apiUrl = import.meta.env.VITE_API_URL || "";
        const res = await fetch(`${apiUrl}/api/auth/approval-status`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const data = await res.json();
          if (data.approved) onApproved();
          else if(data.expired) setExpired(true);
          else onMailDisabled(data.approval_mail_disabled === true);
        }
        else if(res.status===401) setExpired(true);
      } catch {
        // ignore
      }
    };

    const interval = setInterval(check, 5000);
    const onFocus = () => check();
    const onVisibility = () => {if (document.visibilityState === "visible") check();};
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [onApproved, onMailDisabled, expired]);

  return (
    <div className="min-h-[100dvh] flex items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm text-center">
        <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-primary/10 mb-6">
          <Rss className="w-6 h-6 text-primary" />
        </div>

        <div className="inline-flex items-center justify-center w-10 h-10 rounded-full bg-amber-500/10 mb-4">
          <Clock className="w-5 h-5 text-amber-500" />
        </div>

        <h2 className="text-lg font-semibold mb-2">{expired ? "Approval Request Expired" : "Account Pending Approval"}</h2>
        <p className="text-sm text-muted-foreground mb-6">
          {expired ? "This request is no longer available for approval. No access was granted." : mailDisabled ? "Your account is being reviewed. Check back here for approval within 24 hours of signup." : "Your account is being reviewed. You'll receive an email once it's approved. Signups must be approved within 24 hours; expired requests are rejected and deleted during daily cleanup."}
        </p>

        <button
          onClick={onSignOut}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
        >
          <LogOut className="w-4 h-4" /> Sign out
        </button>
      </div>
    </div>
  );
}
