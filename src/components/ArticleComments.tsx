import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import { errorMessage } from "@/lib/errorMessage";
import { useState, useEffect, useCallback } from "react";
import { http } from "@/lib/http";
import { getCurrentUser } from "@/lib/auth";
import { MessageSquare, Pencil, Trash2, Loader2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";

interface Comment {
  id: string;
  content: string;
  created_at: string;
  updated_at: string;
}

interface Props {
  articleId: string;
}

export default function ArticleComments({ articleId }: Props) {
  const { displayZone: timeZone } = useReaderTimeZone();
  const { toast } = useToast();
  const [comments, setComments] = useState<Comment[]>([]);
  const [loading, setLoading] = useState(true);
  const [newComment, setNewComment] = useState("");
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // Returns all of the article's comments ordered created_at ASC (the
      // original shim query had no kind filter either).
      const data = await http.get<Comment[]>(`/api/articles/${articleId}/comments`);
      setComments(data || []);
    } catch (err) {
      console.error("Failed to load comments", err);
    } finally {
      setLoading(false);
    }
  }, [articleId]);

  useEffect(() => { load(); }, [load]);

  const handleAdd = async () => {
    const text = newComment.trim();
    if (!text || saving) return;
    setSaving(true);
    try {
      const user = getCurrentUser();
      if (!user) throw new Error("Not authenticated");
      const data = await http.post<Comment>(`/api/articles/${articleId}/comments`, {
        content: text,
        kind: "note",
      });
      setComments(prev => [...prev, data]);
      setNewComment("");
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleUpdate = async (id: string) => {
    const text = editContent.trim();
    if (!text) return;
    try {
      await http.patch(`/api/articles/comments/${id}`, { content: text });
      setComments(prev => prev.map(c => c.id === id ? { ...c, content: text, updated_at: new Date().toISOString() } : c));
      setEditingId(null);
      setEditContent("");
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await http.del(`/api/articles/comments/${id}`);
      setComments(prev => prev.filter(c => c.id !== id));
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    }
  };

  const formatDate = (iso: string) => {
    const d = new Date(iso);
    return d.toLocaleDateString(undefined, { timeZone, month: "short", day: "numeric", year: "numeric" }) +
      " at " + d.toLocaleTimeString(undefined, { timeZone, hour: "2-digit", minute: "2-digit" });
  };

  return (
    <div className="mt-8 border-t border-border pt-6">
      <div className="flex items-center gap-2 mb-4">
        <MessageSquare className="w-4 h-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold text-foreground">Notes ({comments.length})</h3>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading…</span>
        </div>
      ) : (
        <div className="space-y-3 mb-4">
          {comments.map(c => (
            <div key={c.id} className="group rounded-lg border border-border bg-secondary/30 px-3.5 py-3">
              {editingId === c.id ? (
                <div className="space-y-2">
                  <Textarea
                    value={editContent}
                    onChange={e => setEditContent(e.target.value)}
                    rows={2}
                    autoFocus
                    onKeyDown={e => { if (e.key === "Enter" && e.metaKey) handleUpdate(c.id); }}
                  />
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => handleUpdate(c.id)}>Save</Button>
                    <Button size="sm" variant="ghost" onClick={() => { setEditingId(null); setEditContent(""); }}>Cancel</Button>
                  </div>
                </div>
              ) : (
                <>
                  <p className="text-sm text-foreground whitespace-pre-wrap leading-relaxed">{c.content}</p>
                  <div className="flex items-center justify-between mt-2">
                    <span className="text-[10px] text-muted-foreground">
                      {formatDate(c.created_at)}
                      {c.updated_at !== c.created_at && ` · edited ${formatDate(c.updated_at)}`}
                    </span>
                    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      <button
                        onClick={() => { setEditingId(c.id); setEditContent(c.content); }}
                        className="p-1 rounded hover:bg-secondary transition-colors"
                        title="Edit"
                      >
                        <Pencil className="w-3.5 h-3.5 text-muted-foreground" />
                      </button>
                      <button
                        onClick={() => handleDelete(c.id)}
                        className="p-1 rounded hover:bg-destructive/10 transition-colors"
                        title="Delete"
                      >
                        <Trash2 className="w-3.5 h-3.5 text-destructive" />
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="flex gap-2">
        <Textarea
          value={newComment}
          onChange={e => setNewComment(e.target.value)}
          placeholder="Add a note…"
          rows={2}
          className="flex-1"
          onKeyDown={e => { if (e.key === "Enter" && e.metaKey) handleAdd(); }}
        />
        <Button
          size="icon"
          onClick={handleAdd}
          disabled={saving || !newComment.trim()}
          className="self-end h-9 w-9"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
        </Button>
      </div>
      <p className="text-[10px] text-muted-foreground mt-1">⌘+Enter to submit</p>
    </div>
  );
}
