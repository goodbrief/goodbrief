import type { ArticleRow, FeedRow } from "@/types/apiRows";
import { errorMessage } from "@/lib/errorMessage";
import { useState } from "react";
import { Link, Loader2, Tag as TagIcon, X, Check } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { http } from "@/lib/http";
import { getCurrentUser } from "@/lib/auth";
import { addTagToArticle } from "@/lib/api";
import type { Feed, Tag } from "@/types/rss";

interface QuickAddUrlProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tags: Tag[];
  feeds: Feed[];
  onDone: () => void;
}

export default function QuickAddUrl({ open, onOpenChange, tags, feeds, onDone }: QuickAddUrlProps) {
  const [url, setUrl] = useState("");
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const { toast } = useToast();

  const toggleTag = (id: string) => {
    setSelectedTags((prev) => prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]);
  };

  const handleSubmit = async () => {
    const trimmedUrl = url.trim();
    if (!trimmedUrl) return;
    if (selectedTags.length === 0) {
      toast({ title: "Select at least one tag", variant: "destructive" });
      return;
    }

    setLoading(true);
    try {
      const user = getCurrentUser();
      if (!user) throw new Error("Not authenticated");

      // Duplicate check FIRST (exact-match url param; UNIQUE(user_id,url)
      // guarantees at most one row) — mirrors the old select-by-url and avoids
      // creating a Bookmarks feed when the URL already lives in another feed.
      const existingByUrl = await http.get<ArticleRow[]>("/api/articles", { query: { url: trimmedUrl, limit: 1 } });

      let articleId: string;
      if (existingByUrl && existingByUrl.length > 0) {
        articleId = existingByUrl[0].id;
      } else {
        // Get or create a "Bookmarks" feed. feeds has UNIQUE(user_id, url) and
        // POST /api/feeds 500s on a duplicate, so check before creating
        // (replaces the old upsert on (user_id, url)).
        let bookmarkFeed = feeds.find(f => f.title === "Bookmarks" && f.url === "bookmarks://local");
        if (!bookmarkFeed) {
          const existingFeeds = await http.get<FeedRow[]>("/api/feeds", { query: { url: "bookmarks://local" } });
          const feedRow = existingFeeds && existingFeeds.length > 0
            ? existingFeeds[0]
            : await http.post<FeedRow>("/api/feeds", { title: "Bookmarks", url: "bookmarks://local", category: "Bookmarks", icon: "🔖", feed_type: "rss" });
          bookmarkFeed = { id: feedRow.id, title: feedRow.title, url: feedRow.url, category: feedRow.category || "Bookmarks", icon: "🔖" };
        }

        // Extract title from URL (basic)
        let title = trimmedUrl;
        try {
          const hostname = new URL(trimmedUrl).hostname.replace("www.", "");
          title = `${hostname} — ${trimmedUrl.split("/").pop() || "Bookmark"}`;
        } catch { /* Metadata is optional when saving a bookmark. */ }

        // ignore_duplicates covers the race where the URL lands between the
        // check above and this insert; [] back means it exists after all.
        const inserted = await http.post<ArticleRow[]>("/api/articles", {
          rows: [{
            feed_id: bookmarkFeed.id,
            title,
            url: trimmedUrl,
            content: "",
            excerpt: "",
            is_read: false,
            is_starred: false,
          }],
          ignore_duplicates: true,
        });
        if (inserted && inserted.length > 0) {
          articleId = inserted[0].id;
        } else {
          const raced = await http.get<ArticleRow[]>("/api/articles", { query: { url: trimmedUrl, limit: 1 } });
          if (!raced || raced.length === 0) throw new Error("This URL is already saved but couldn't be located to tag");
          articleId = raced[0].id;
        }
      }

      // Add all selected tags
      await Promise.all(selectedTags.map((tagId) => addTagToArticle(articleId, tagId)));

      toast({ title: "Added!", description: `URL tagged with ${selectedTags.length} tag(s)` });
      setUrl("");
      setSelectedTags([]);
      onOpenChange(false);
      onDone();
    } catch (err: unknown) {
      console.error(err);
      toast({ title: "Failed", description: errorMessage(err), variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-serif">Quick Add URL</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <Link className="w-4 h-4 text-muted-foreground flex-shrink-0" />
            <Input
              autoFocus
              placeholder="Paste URL here…"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") handleSubmit(); }}
            />
          </div>

          <div>
            <p className="text-xs font-medium text-muted-foreground mb-2">Select tags:</p>
            <div className="flex flex-wrap gap-2">
              {tags.map((tag) => {
                const isSelected = selectedTags.includes(tag.id);
                return (
                  <button
                    key={tag.id}
                    onClick={() => toggleTag(tag.id)}
                    className={`text-xs font-medium px-3 py-1.5 rounded-full transition-all duration-150 flex items-center gap-1 ${
                      isSelected
                        ? "bg-primary text-primary-foreground ring-1 ring-primary/30"
                        : "bg-secondary text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                    }`}
                  >
                    {isSelected && <Check className="w-3 h-3" />}
                    {tag.name}
                  </button>
                );
              })}
              {tags.length === 0 && <p className="text-xs text-muted-foreground">No tags created yet</p>}
            </div>
          </div>

          <Button onClick={handleSubmit} disabled={loading || !url.trim() || selectedTags.length === 0} className="w-full">
            {loading ? <><Loader2 className="w-4 h-4 animate-spin mr-2" /> Adding…</> : "Add & Tag"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
