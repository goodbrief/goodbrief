import { Modal } from "@/components/ui/modal";
import { useState } from "react";
import { updatePassword } from "@/lib/auth";
import { Lock } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

interface Props {
  open: boolean;
  onDone: () => void;
}

export default function ResetPasswordDialog({ open, onDone }: Props) {
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const { toast } = useToast();

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 6) {
      toast({ title: "Password too short", description: "Minimum 6 characters.", variant: "destructive" });
      return;
    }
    setLoading(true);
    const { error } = await updatePassword(password);
    setLoading(false);
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    } else {
      toast({ title: "Password updated" });
      onDone();
    }
  };

  return (
    <Modal label="Set new password"><div className="fixed inset-0 z-[200] bg-black/60 flex items-center justify-center px-4">
      <form onSubmit={handleSubmit} className="bg-background rounded-2xl p-6 w-full max-w-sm space-y-4 shadow-xl">
        <h2 className="text-lg font-semibold">Set New Password</h2>
        <div className="relative">
          <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="New password"
            required
            minLength={6}
            autoFocus
            className="w-full pl-10 pr-4 py-3 rounded-xl bg-secondary text-sm outline-none ring-1 ring-transparent focus:ring-primary transition-all"
          />
        </div>
        <button
          type="submit"
          disabled={loading}
          className="w-full py-3 rounded-xl bg-primary text-primary-foreground font-medium text-sm hover:opacity-90 transition-opacity disabled:opacity-50"
        >
          {loading ? "Updating..." : "Update Password"}
        </button>
      </form>
    </div></Modal>
  );
}
