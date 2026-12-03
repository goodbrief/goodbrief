import type { FeedRow } from "@/types/apiRows";
import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import { useState } from "react";
import { X, Loader2, AtSign, Users, Newspaper, KeyRound } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { http } from "@/lib/http";
import { getCurrentUser } from "@/lib/auth";
import { syncXFeed } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import XImportFollowing from "@/components/XImportFollowing";
import AddXNewsSearch from "@/components/AddXNewsSearch";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAccountAdded: () => void;
}

// X logo as inline SVG
const XLogo = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.748l7.73-8.835L1.254 2.25H8.08l4.259 5.632zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
  </svg>
);

export default function AddXAccount({ open, onOpenChange, onAccountAdded }: Props) {
  const { toast } = useToast();
  const [handle, setHandle] = useState("");
  const [adding, setAdding] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showNewsSearch, setShowNewsSearch] = useState(false);


  if (!open && !showImport && !showNewsSearch) return null;

  const normalizedHandle = handle.trim().replace(/^@/, "");

  const handleAdd = async () => {
    if (!normalizedHandle) return;
    setAdding(true);
    try {
      const user = getCurrentUser();
      if (!user) throw new Error("Not authenticated");

      // Check for duplicates (exact-match url filter; user scoping is
      // enforced server-side from the auth token)
      const existing = await http.get<FeedRow[]>("/api/feeds", { query: { url: `x://@${normalizedHandle}` } });
      if (existing && existing.length > 0) throw new Error(`@${normalizedHandle} is already in your feeds.`);

      // Insert feed — user_id comes from the token server-side
      const newFeed = await http.post<FeedRow>("/api/feeds", {
        title: `@${normalizedHandle}`,
        url: `x://@${normalizedHandle}`,
        category: "X",
        icon: "𝕏",
        feed_type: "x",
        extraction_config: {},
      });

      // Fire-and-forget initial sync
      syncXFeed(newFeed.id).catch(console.error);

      toast({ title: "X account added", description: `@${normalizedHandle} is being fetched…` });
      setHandle("");
      onAccountAdded();
      onOpenChange(false);
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setAdding(false);
    }
  };

  // Sub-dialogs rendered on top
  if (showImport) {
    return (
      <XImportFollowing
        open
        onOpenChange={(v) => { setShowImport(false); if (!v) onOpenChange(false); }}
        onImported={() => { setShowImport(false); onAccountAdded(); onOpenChange(false); }}
      />
    );
  }

  if (showNewsSearch) {
    return (
      <AddXNewsSearch
        open
        onOpenChange={(v) => { setShowNewsSearch(false); if (!v) onOpenChange(false); }}
        onAdded={() => { setShowNewsSearch(false); onAccountAdded(); onOpenChange(false); }}
      />
    );
  }

  return (
    <Modal label="Add X source" onClose={() => onOpenChange(false)}><div className="fixed inset-0 z-50 bg-foreground/40 backdrop-blur-sm flex items-end sm:items-center justify-center">
      <div className="bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-md flex flex-col safe-bottom">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h2 className="font-serif text-lg font-semibold flex items-center gap-2">
            <XLogo className="w-4 h-4" /> Add X Source
          </h2>
          <button onClick={() => onOpenChange(false)} className="p-1 rounded-lg hover:bg-secondary transition-colors">
            <X className="w-5 h-5 text-muted-foreground" />
          </button>
        </div>
        <div className="p-5 space-y-4">
          {/* Import following CTA */}
          <button
            onClick={() => setShowImport(true)}
            className="w-full flex items-center gap-3 px-4 py-3 rounded-xl border border-primary/30 bg-primary/5 hover:bg-primary/10 transition-colors text-left"
          >
            <div className="w-9 h-9 rounded-full bg-primary/10 flex items-center justify-center flex-shrink-0">
              <Users className="w-4 h-4 text-primary" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-foreground">Import your following list</p>
              <p className="text-xs text-muted-foreground">Connect X to choose accounts; your saved bearer token powers ongoing feed sync</p>
            </div>
          </button>

          {/* News Search CTA */}
          <button
            onClick={() => setShowNewsSearch(true)}
            className="w-full flex items-center gap-3 px-4 py-3 rounded-xl border border-border bg-secondary/30 hover:bg-secondary/60 transition-colors text-left"
          >
            <div className="w-9 h-9 rounded-full bg-secondary flex items-center justify-center flex-shrink-0">
              <Newspaper className="w-4 h-4 text-muted-foreground" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-foreground">News search</p>
              <p className="text-xs text-muted-foreground">Follow topics using your own X bearer token</p>
            </div>
          </button>

          <div className="flex items-center gap-2">
            <div className="flex-1 h-px bg-border" />
            <span className="text-xs text-muted-foreground">or add one account</span>
            <div className="flex-1 h-px bg-border" />
          </div>

          <div className="rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 px-3 py-2.5 flex gap-2">
            <KeyRound className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 flex-shrink-0 mt-0.5" />
            <div className="text-[11px] text-amber-900 dark:text-amber-200 leading-relaxed">
              Every X data feature requires your own <strong>X Bearer Token</strong> in Settings → API Keys, including account feeds, News search, and ongoing sync after an import. GoodBrief does not provide a shared X key.
            </div>
          </div>

          <div>
            <label className="text-xs font-medium text-muted-foreground mb-1 block">X handle *</label>
            <div className="relative">
              <AtSign className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                value={handle}
                onChange={(e) => setHandle(e.target.value)}
                placeholder="elonmusk"
                className="pl-9"
                autoFocus
                onKeyDown={(e) => { if (e.key === "Enter") handleAdd(); }}
              />
            </div>
            <p className="text-[10px] text-muted-foreground mt-1">Enter the handle without the @, e.g. <span className="font-mono">sama</span></p>
          </div>

          <div className="rounded-lg bg-secondary/50 border border-border/50 px-3 py-2.5 space-y-1">
            <p className="text-xs font-medium text-foreground">What gets fetched</p>
            <ul className="text-[11px] text-muted-foreground space-y-0.5 list-disc list-inside">
              <li>Original posts, retweets, and quote-tweets (replies excluded)</li>
              <li>Up to 20 posts per sync</li>
              <li>Images and link previews</li>
            </ul>
          </div>

          <Button onClick={handleAdd} disabled={adding || !normalizedHandle} className="w-full gap-2">
            {adding ? <><Loader2 className="w-4 h-4 animate-spin" />Adding…</> : <><AtSign className="w-4 h-4" />Add @{normalizedHandle || "handle"}</>}
          </Button>
        </div>
      </div>
    </div></Modal>
  );
}
