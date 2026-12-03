import type { FeedRow } from "@/types/apiRows";
import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import { useState } from "react";
import { X, Loader2, Newspaper, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { http } from "@/lib/http";
import { getCurrentUser } from "@/lib/auth";
import { syncXFeed } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded: () => void;
}

const XLogo = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.748l7.73-8.835L1.254 2.25H8.08l4.259 5.632zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
  </svg>
);

const EXAMPLE_QUERIES = [
  { label: "AI & LLMs", query: "artificial intelligence LLM" },
  { label: "Crypto", query: "bitcoin ethereum crypto" },
  { label: "Startups", query: "startup funding raise series" },
  { label: "Science", query: "science research discovery" },
];

export default function AddXNewsSearch({ open, onOpenChange, onAdded }: Props) {
  const { toast } = useToast();
  const [query, setQuery] = useState("");
  const [feedName, setFeedName] = useState("");
  const [maxResults, setMaxResults] = useState(10);
  const [adding, setAdding] = useState(false);


  if (!open) return null;

  const handleAdd = async () => {
    const trimmedQuery = query.trim();
    const trimmedName = feedName.trim() || trimmedQuery;
    if (!trimmedQuery) return;
    setAdding(true);
    try {
      const user = getCurrentUser();
      if (!user) throw new Error("Not authenticated");

      // Check for duplicate query (exact-match url filter; user scoping is
      // enforced server-side from the auth token)
      const existing = await http.get<FeedRow[]>("/api/feeds", { query: { url: `x-news://${encodeURIComponent(trimmedQuery)}` } });
      if (existing && existing.length > 0) throw new Error("A news search with this query already exists.");

      // Insert feed — user_id comes from the token server-side
      const newFeed = await http.post<FeedRow>("/api/feeds", {
        title: trimmedName,
        url: `x-news://${encodeURIComponent(trimmedQuery)}`,
        category: "X",
        icon: "📰",
        feed_type: "x",
        feed_subtype: "news",
        extraction_config: {
          news_query: trimmedQuery,
          max_results: maxResults,
        },
      });

      // Fire initial sync
      syncXFeed(newFeed.id, "news").catch(console.error);

      toast({ title: "News search added", description: `"${trimmedName}" is being fetched…` });
      setQuery("");
      setFeedName("");
      onAdded();
      onOpenChange(false);
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setAdding(false);
    }
  };

  return (
    <Modal label="Add X news search" onClose={() => onOpenChange(false)}><div className="fixed inset-0 z-50 bg-foreground/40 backdrop-blur-sm flex items-end sm:items-center justify-center">
      <div className="bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-md flex flex-col safe-bottom">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h2 className="font-serif text-lg font-semibold flex items-center gap-2">
            <XLogo className="w-4 h-4" /> Add News Search
          </h2>
          <button onClick={() => onOpenChange(false)} className="p-1 rounded-lg hover:bg-secondary transition-colors">
            <X className="w-5 h-5 text-muted-foreground" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto max-h-[75vh]">
          {/* Info banner */}
          <div className="flex items-start gap-3 px-3 py-2.5 rounded-lg bg-primary/5 border border-primary/20">
            <Newspaper className="w-4 h-4 text-primary mt-0.5 flex-shrink-0" />
            <p className="text-xs text-muted-foreground">
              Uses your saved X bearer token for the News search and for any underlying posts you choose to load. GoodBrief does not provide a shared X key; configure yours in Settings → API Keys first.
            </p>
          </div>

          {/* Quick examples */}
          <div>
            <p className="text-xs font-medium text-muted-foreground mb-2">Quick start</p>
            <div className="flex flex-wrap gap-1.5">
              {EXAMPLE_QUERIES.map((ex) => (
                <button
                  key={ex.label}
                  onClick={() => { setQuery(ex.query); if (!feedName) setFeedName(ex.label); }}
                  className="text-[11px] px-2.5 py-1 rounded-full border border-border bg-secondary/50 hover:bg-secondary transition-colors"
                >
                  {ex.label}
                </button>
              ))}
            </div>
          </div>

          {/* Search query */}
          <div>
            <label className="text-xs font-medium text-muted-foreground mb-1 block">Search query *</label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder='e.g. "climate change" renewable energy'
                className="pl-9 font-mono text-sm"
                autoFocus
                onKeyDown={(e) => { if (e.key === "Enter") handleAdd(); }}
              />
            </div>
            <p className="text-[10px] text-muted-foreground mt-1">
              Use keywords and <span className="font-mono">"exact phrases"</span>. Tweet operators like lang: or -is:retweet do not work here.
            </p>
          </div>

          {/* Feed name */}
          <div>
            <label className="text-xs font-medium text-muted-foreground mb-1 block">Feed name</label>
            <Input
              value={feedName}
              onChange={(e) => setFeedName(e.target.value)}
              placeholder="e.g. AI News"
              className="text-sm"
            />
            <p className="text-[10px] text-muted-foreground mt-1">Leave blank to use the query as the name</p>
          </div>

          {/* Max results */}
          <div>
            <label className="text-xs font-medium text-muted-foreground mb-1 block">Max results per sync</label>
            <div className="flex gap-2">
              {[5, 10, 20, 50].map((n) => (
                <button
                  key={n}
                  onClick={() => setMaxResults(n)}
                  className={`flex-1 py-1.5 text-xs rounded-lg border transition-colors ${maxResults === n ? "border-primary bg-primary/10 text-primary font-medium" : "border-border bg-secondary/50 text-muted-foreground hover:bg-secondary"}`}
                >
                  {n}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground mt-1">X charges for returned News objects, not one flat credit per search. New searches check twice daily; adjust hours and coverage in Manage X Sources. Loading underlying posts costs extra.</p>
          </div>

          <Button onClick={handleAdd} disabled={adding || !query.trim()} className="w-full gap-2">
            {adding
              ? <><Loader2 className="w-4 h-4 animate-spin" />Adding…</>
              : <><Newspaper className="w-4 h-4" />Add News Search</>
            }
          </Button>
        </div>
      </div>
    </div></Modal>
  );
}
