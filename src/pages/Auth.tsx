import { DOCS_URL } from "@/lib/docs";
import { errorMessage } from "@/lib/errorMessage";
import { useState } from "react";
import { signIn, signUp } from "@/lib/auth";
import { auth, sendPasswordResetEmail } from "@/lib/firebase-auth";
import { Rss, Mail, Lock, User, ArrowRight, ArrowLeft } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import type { MultiFactorResolver } from "firebase/auth";
import TotpChallenge from "@/components/TotpChallenge";
import { signInWithPasskey, passkeysSupported } from "@/lib/passkeys";

export default function AuthPage() {
  const [mode, setMode] = useState<"login" | "signup" | "reset">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [loading, setLoading] = useState(false);
  const [resolver, setResolver] = useState<MultiFactorResolver | null>(null);
  const { toast } = useToast();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);

    try {
      if (mode === "reset") {
        await sendPasswordResetEmail(auth, email);
        toast({
          title: "Check your email",
          description: "We sent you a password reset link.",
        });
        setMode("login");
      } else if (mode === "signup") {
        const { error } = await signUp({
          email,
          password,
          displayName,
        });
        if (error) throw error;
        // User is signed in and will see the email verification screen
      } else {
        const { error } = await signIn({ email, password });
        setPassword("");
        if (error?.mfaResolver) { setResolver(error.mfaResolver); return; }
        if (error) throw error;
      }
    } catch (err: unknown) {
      toast({
        title: "Error",
        description: errorMessage(err),
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[100dvh] flex items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm">
        {/* Logo */}
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-primary/10">
            <Rss className="w-6 h-6 text-primary" />
          </div>
        </div>

        {resolver ? <TotpChallenge resolver={resolver} onVerified={() => setResolver(null)} onCancel={() => setResolver(null)} /> : <>
        <form onSubmit={handleSubmit} className="space-y-3">
          {mode === "signup" && (
            <div className="relative">
              <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Display name"
                className="w-full pl-10 pr-4 py-3 rounded-xl bg-secondary text-sm outline-none ring-1 ring-transparent focus:ring-primary transition-all"
              />
            </div>
          )}

          <div className="relative">
            <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Email"
              required
              className="w-full pl-10 pr-4 py-3 rounded-xl bg-secondary text-sm outline-none ring-1 ring-transparent focus:ring-primary transition-all"
            />
          </div>

          {mode !== "reset" && (
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password"
                required
                minLength={6}
                className="w-full pl-10 pr-4 py-3 rounded-xl bg-secondary text-sm outline-none ring-1 ring-transparent focus:ring-primary transition-all"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-primary text-primary-foreground font-medium text-sm hover:opacity-90 transition-opacity disabled:opacity-50"
          >
            {loading ? "Please wait…" : mode === "reset" ? "Send Reset Link" : mode === "login" ? "Sign In" : "Create Account"}
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>

        {mode === "login" && passkeysSupported() && <button type="button" disabled={loading} className="mt-3 w-full rounded-xl border border-border py-3 text-sm disabled:opacity-50" onClick={async () => {
          setLoading(true);
          try { await signInWithPasskey(); }
          catch (err) { toast({ title: "Passkey sign-in failed", description: err instanceof Error ? err.message : "Please try again.", variant: "destructive" }); }
          finally { setLoading(false); }
        }}>Sign in with a passkey</button>}

        {mode === "login" && (
          <p className="text-center text-sm text-muted-foreground mt-3">
            <button
              onClick={() => setMode("reset")}
              className="text-primary font-medium hover:underline"
            >
              Forgot password?
            </button>
          </p>
        )}

        <p className="text-center text-sm text-muted-foreground mt-3">
          {mode === "reset" ? (
            <button
              onClick={() => setMode("login")}
              className="text-primary font-medium hover:underline inline-flex items-center gap-1"
            >
              <ArrowLeft className="w-3 h-3" /> Back to sign in
            </button>
          ) : (
            <>
              {mode === "login" ? "Don't have an account?" : "Already have an account?"}{" "}
              <button
                onClick={() => setMode(mode === "login" ? "signup" : "login")}
                className="text-primary font-medium hover:underline"
              >
                {mode === "login" ? "Sign up" : "Sign in"}
              </button>
            </>
          )}
        </p>
        </>}
        <p className="text-center text-xs text-muted-foreground mt-6">
          <a href="https://goodbrief.co/" className="hover:underline">Open source</a>{" · "}
          <a href={DOCS_URL} className="hover:underline">Documentation</a>
        </p>
      </div>
    </div>
  );
}
