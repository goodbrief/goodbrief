import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import { errorMessage } from "@/lib/errorMessage";
import { useState, useEffect, useRef, useCallback } from "react";
import { useRouteField } from "@/hooks/useAppRoute";
import { http } from "@/lib/http";
import { getCurrentUser } from "@/lib/auth";
import {
  MessageSquare, Sparkles, Send, Loader2, Trash2, Bot, User,
  Pencil, ShieldCheck, FileText, Lightbulb, Globe, Paperclip,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { parseMarkdown, sanitizeHtml } from "@/lib/markdownUtils";
import { toast } from "sonner";
import ArticleAttachments from "./ArticleAttachments";

// ─── Types ────────────────────────────────────────────────────────────────────

interface Note {
  id: string;
  content: string;
  created_at: string;
  updated_at: string;
}

interface AIMessage {
  role: "user" | "assistant";
  content: string;
  id?: string;
}

interface ArticleNotesPanelProps {
  articleId: string;
  targetMessageId?: string;
  targetAttachmentId?: string;
  article: {
    title: string;
    url?: string;
    feedTitle?: string;
    publishedAt?: string;
    content?: string | null;
    excerpt?: string | null;
    aiSummary?: string | null;
    sourceKind?: "podcast" | "youtube";
  };
}

// ─── Constants ────────────────────────────────────────────────────────────────

const AI_COMMENT_MARKER = "__ai_chat__";

function isAiMsg(content: string) { return content.startsWith(AI_COMMENT_MARKER); }
function encodeAi(role: "user" | "assistant", text: string) {
  return `${AI_COMMENT_MARKER}${JSON.stringify({ role, text })}`;
}
function decodeAi(content: string): { role: "user" | "assistant"; text: string } | null {
  if (!content.startsWith(AI_COMMENT_MARKER)) return null;
  try { return JSON.parse(content.slice(AI_COMMENT_MARKER.length)); } catch { return null; }
}

const QUICK_PROMPTS = [
  { icon: <ShieldCheck className="w-3.5 h-3.5" />, label: "Fact-check", text: "Please fact-check the key claims in this article. Identify what checks out, what's unverified, and any potential issues with framing or missing context." },
  { icon: <FileText className="w-3.5 h-3.5" />, label: "Summarize", text: "Give me a concise summary of this article — the key points, main argument, and most important takeaways." },
  { icon: <Lightbulb className="w-3.5 h-3.5" />, label: "Key insights", text: "What are the most novel or surprising insights in this article? What should I remember from it?" },
  { icon: <Globe className="w-3.5 h-3.5" />, label: "Broader context", text: "Put this article in broader context. What's the background, who are the key players, and what are the wider implications?" },
];

// ─── Sub-components ───────────────────────────────────────────────────────────

function AIBubble({ content }: { content: string }) {
  const html = parseMarkdown(content || "…", { breaks: true, gfm: true });
  return (
    <div
      className="prose prose-sm prose-neutral max-w-none text-sm leading-relaxed
        [&_p]:mb-2 [&_p]:text-muted-foreground [&_p:last-child]:mb-0
        [&_ul]:text-sm [&_ul]:pl-4 [&_ul]:mb-2 [&_ul]:space-y-0.5 [&_li]:text-muted-foreground
        [&_ol]:pl-4 [&_ol]:mb-2 [&_li]:text-muted-foreground
        [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:text-foreground [&_h2]:mt-3 [&_h2]:mb-1
        [&_h3]:text-sm [&_h3]:font-semibold [&_h3]:text-foreground [&_h3]:mt-3 [&_h3]:mb-1
        [&_strong]:text-foreground [&_em]:text-muted-foreground
        [&_code]:bg-secondary [&_code]:px-1 [&_code]:rounded [&_code]:text-xs [&_code]:font-mono
        [&_blockquote]:border-l-2 [&_blockquote]:border-primary/40 [&_blockquote]:pl-3 [&_blockquote]:italic [&_blockquote]:text-muted-foreground"
      dangerouslySetInnerHTML={{ __html: sanitizeHtml(html, { mode: "ai_markdown" }) }}
    />
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function ArticleNotesPanel({ articleId, article, targetMessageId, targetAttachmentId }: ArticleNotesPanelProps) {
  const { displayZone: timeZone } = useReaderTimeZone();
  const [tab, setTab] = useRouteField("articleTab");
  useEffect(() => { if (targetAttachmentId) setTab("files"); }, [articleId, targetAttachmentId]);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (tab !== "ai") panelRef.current?.scrollIntoView?.({ block: "start" });
  }, [tab]);

  // Notes state
  const [notes, setNotes] = useState<Note[]>([]);
  const [notesLoading, setNotesLoading] = useState(true);
  const [noteInput, setNoteInput] = useState("");
  const [noteSaving, setNoteSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState("");

  // AI chat state
  const [aiMessages, setAiMessages] = useState<AIMessage[]>([]);
  const [aiLoading, setAiLoading] = useState(true);
  const [aiInput, setAiInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [includeSourceContext, setIncludeSourceContext] = useState(false);

  const aiBottomRef = useRef<HTMLDivElement>(null);
  const aiInputRef = useRef<HTMLTextAreaElement>(null);
  const matchedMessageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!targetMessageId || aiLoading || !aiMessages.some(m => m.id === targetMessageId)) return;
    setTab("ai");
    const timer = setTimeout(() => {
      matchedMessageRef.current?.scrollIntoView({ block: "center", behavior: "auto" });
      matchedMessageRef.current?.focus({ preventScroll: true });
    }, 100);
    return () => clearTimeout(timer);
  }, [targetMessageId, aiLoading, articleId]);

  // ── Load notes ──────────────────────────────────────────────────────────────
  const loadNotes = useCallback(async () => {
    setNotesLoading(true);
    try {
      // kind=note → server excludes __ai_chat__-marked rows, ordered created_at ASC
      const data = await http.get<Note[]>(`/api/articles/${articleId}/comments`, {
        query: { kind: "note" },
      });
      setNotes((data || []).filter((c) => !isAiMsg(c.content)));
    } catch (err) { console.error("Failed to load notes", err); }
    finally { setNotesLoading(false); }
  }, [articleId]);

  // ── Load AI messages ────────────────────────────────────────────────────────
  const loadAiMessages = useCallback(async () => {
    setAiLoading(true);
    try {
      // kind=ai_chat → server returns only __ai_chat__-marked rows, ordered created_at ASC
      const data = await http.get<Note[]>(`/api/articles/${articleId}/comments`, {
        query: { kind: "ai_chat" },
      });
      const msgs: AIMessage[] = (data || [])
        .filter((c) => isAiMsg(c.content))
        .map((c) => {
          const d = decodeAi(c.content);
          return d ? { id: c.id, role: d.role, content: d.text } : null;
        })
        .filter(Boolean) as AIMessage[];
      setAiMessages(msgs);
    } catch (err) { console.error("Failed to load AI messages", err); }
    finally { setAiLoading(false); }
  }, [articleId]);

  useEffect(() => { loadNotes(); loadAiMessages(); }, [loadNotes, loadAiMessages]);
  useEffect(() => { setIncludeSourceContext(false); }, [articleId]);

  // Only scroll to bottom when actively streaming a new AI response, not on initial load
  useEffect(() => {
    if (tab === "ai" && streaming) {
      aiBottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [aiMessages, tab, streaming]);

  // ── Notes CRUD ──────────────────────────────────────────────────────────────
  const handleAddNote = async () => {
    const text = noteInput.trim();
    if (!text || noteSaving) return;
    setNoteSaving(true);
    try {
      const user = getCurrentUser();
      if (!user) throw new Error("Not authenticated");
      const data = await http.post<Note>(`/api/articles/${articleId}/comments`, {
        content: text,
        kind: "note",
      });
      setNotes(prev => [...prev, data]);
      setNoteInput("");
    } catch (err: unknown) {
      toast.error(errorMessage(err) || "Failed to save note");
    } finally { setNoteSaving(false); }
  };

  const handleUpdateNote = async (id: string) => {
    const text = editContent.trim();
    if (!text) return;
    try {
      await http.patch(`/api/articles/comments/${id}`, { content: text });
      setNotes(prev => prev.map(c => c.id === id ? { ...c, content: text, updated_at: new Date().toISOString() } : c));
      setEditingId(null); setEditContent("");
    } catch (err: unknown) { toast.error(errorMessage(err)); }
  };

  const handleDeleteNote = async (id: string) => {
    try {
      await http.del(`/api/articles/comments/${id}`);
      setNotes(prev => prev.filter(c => c.id !== id));
    } catch (err: unknown) { toast.error(errorMessage(err)); }
  };

  // ── AI chat ─────────────────────────────────────────────────────────────────
  const persistAiMsg = async (role: "user" | "assistant", text: string) => {
    try {
      const user = getCurrentUser();
      if (!user) return undefined;
      const data = await http.post<{ id: string }>(`/api/articles/${articleId}/comments`, {
        content: encodeAi(role, text),
        kind: "ai_chat",
      });
      return data?.id as string | undefined;
    } catch { return undefined; }
  };

  const sendAiMessage = async (text: string) => {
    if (!text.trim() || streaming) return;
    setAiInput("");

    const userMsg: AIMessage = { role: "user", content: text };
    setAiMessages(prev => [...prev, userMsg]);
    const userId = await persistAiMsg("user", text);
    if (userId) setAiMessages(prev => prev.map((m, i) => i === prev.length - 1 ? { ...m, id: userId } : m));

    const historyForApi = [...aiMessages, { role: "user" as const, content: text }].slice(-50);
    setStreaming(true);
    setAiMessages(prev => [...prev, { role: "assistant", content: "" }]);

    let accum = "";
    try {
      const apiUrl = import.meta.env.VITE_API_URL || "";
      const { getIdToken } = await import("@/lib/firebase-auth");
      const token = await getIdToken();

      const resp = await fetch(`${apiUrl}/api/articles/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          articleId,
          messages: historyForApi,
          includeSourceContext,
        }),
      });

      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: `HTTP ${resp.status}` }));
        throw new Error(err.error || `HTTP ${resp.status}`);
      }

      const reader = resp.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let done = false;

      while (!done) {
        const { done: d, value } = await reader.read();
        if (d) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) !== -1) {
          let line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          if (line.endsWith("\r")) line = line.slice(0, -1);
          if (!line.startsWith("data:")) continue;
          const json = line.slice(5).trim();
          if (json === "[DONE]") { done = true; break; }
          try {
            const parsed = JSON.parse(json);
            if (parsed.text) {
              accum += parsed.text;
              setAiMessages(prev => {
                const next = [...prev];
                next[next.length - 1] = { role: "assistant", content: accum };
                return next;
              });
            }
            if (parsed.error) throw new Error(parsed.error);
          } catch (e: unknown) {
            const message = errorMessage(e);
            if (message && !message.includes("JSON")) throw e;
          }
        }
      }
    } catch (err: unknown) {
      toast.error(errorMessage(err) || "AI request failed");
      setAiMessages(prev => {
        const next = [...prev];
        if (next[next.length - 1]?.role === "assistant" && !next[next.length - 1].content) next.pop();
        return next;
      });
      setStreaming(false);
      return;
    }

    setStreaming(false);
    if (accum) {
      const assistantId = await persistAiMsg("assistant", accum);
      if (assistantId) {
        setAiMessages(prev => {
          const next = [...prev];
          next[next.length - 1] = { ...next[next.length - 1], id: assistantId };
          return next;
        });
      }
    }
  };

  const handleClearAi = async () => {
    try {
      // Single bulk delete of all __ai_chat__-marked comments for this article
      await http.del(`/api/articles/${articleId}/comments`, { query: { kind: "ai_chat" } });
      setAiMessages([]);
    } catch (err) { console.error("Failed to clear AI chat", err); }
  };

  const formatDate = (iso: string) => {
    const d = new Date(iso);
    return d.toLocaleDateString(undefined, { timeZone, month: "short", day: "numeric" }) +
      " " + d.toLocaleTimeString(undefined, { timeZone, hour: "2-digit", minute: "2-digit" });
  };

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div ref={panelRef} className="mt-8 border-t border-border pt-1">
      {/* Tab bar */}
      <div className="flex items-center gap-1 mb-4">
        <button
          onClick={() => setTab("ai")}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
            tab === "ai"
              ? "bg-secondary text-foreground"
              : "text-muted-foreground hover:text-foreground hover:bg-secondary/50"
          }`}
        >
          <Sparkles className="w-3.5 h-3.5" />
          AI Chat
          {aiMessages.length > 0 && (
            <span className="text-xs bg-primary/15 text-primary px-1.5 py-0.5 rounded-full font-medium leading-none">
              {Math.ceil(aiMessages.length / 2)}
            </span>
          )}
        </button>
        <button
          onClick={() => setTab("notes")}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
            tab === "notes"
              ? "bg-secondary text-foreground"
              : "text-muted-foreground hover:text-foreground hover:bg-secondary/50"
          }`}
        >
          <MessageSquare className="w-3.5 h-3.5" />
          Notes
          {notes.length > 0 && (
            <span className="text-xs bg-primary/15 text-primary px-1.5 py-0.5 rounded-full font-medium leading-none">
              {notes.length}
            </span>
          )}
        </button>
        <button onClick={() => setTab("files")}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${tab === "files" ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground hover:bg-secondary/50"}`}>
          <Paperclip className="w-3.5 h-3.5" /> Files
        </button>
        {tab === "ai" && aiMessages.length > 0 && (
          <button
            onClick={handleClearAi}
            className="ml-auto p-1.5 rounded hover:bg-destructive/10 transition-colors"
            title="Clear conversation"
          >
            <Trash2 className="w-3.5 h-3.5 text-muted-foreground hover:text-destructive" />
          </button>
        )}
      </div>

      <div className={tab === "files" ? "" : "hidden"}>
        {tab === "files" && <ArticleAttachments key={articleId} articleId={articleId} targetId={targetAttachmentId} />}
      </div>

      {/* ── NOTES TAB ─────────────────────────────────────────────────────── */}
      {tab === "notes" && (
        <div>
          {notesLoading ? (
            <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin" /><span>Loading…</span>
            </div>
          ) : (
            <div className="space-y-2 mb-4">
              {notes.map(c => (
                <div key={c.id} className="group rounded-lg border border-border bg-secondary/30 px-3.5 py-3">
                  {editingId === c.id ? (
                    <div className="space-y-2">
                      <Textarea
                        value={editContent}
                        onChange={e => setEditContent(e.target.value)}
                        rows={2}
                        autoFocus
                        onKeyDown={e => { if (e.key === "Enter" && e.metaKey) handleUpdateNote(c.id); }}
                      />
                      <div className="flex gap-2">
                        <Button size="sm" onClick={() => handleUpdateNote(c.id)}>Save</Button>
                        <Button size="sm" variant="ghost" onClick={() => { setEditingId(null); setEditContent(""); }}>Cancel</Button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <p className="text-sm text-foreground whitespace-pre-wrap leading-relaxed">{c.content}</p>
                      <div className="flex items-center justify-between mt-2">
                        <span className="text-[10px] text-muted-foreground">{formatDate(c.created_at)}{c.updated_at !== c.created_at && " · edited"}</span>
                        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                          <button onClick={() => { setEditingId(c.id); setEditContent(c.content); }} className="p-1 rounded hover:bg-secondary transition-colors" title="Edit">
                            <Pencil className="w-3.5 h-3.5 text-muted-foreground" />
                          </button>
                          <button onClick={() => handleDeleteNote(c.id)} className="p-1 rounded hover:bg-destructive/10 transition-colors" title="Delete">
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
              value={noteInput}
              onChange={e => setNoteInput(e.target.value)}
              placeholder="Add a note…"
              rows={2}
              className="flex-1 resize-none"
              onKeyDown={e => { if (e.key === "Enter" && e.metaKey) handleAddNote(); }}
            />
            <Button size="icon" onClick={handleAddNote} disabled={noteSaving || !noteInput.trim()} className="self-end h-9 w-9">
              {noteSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            </Button>
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <p className="text-[10px] text-muted-foreground">⌘+Enter to submit</p>
            <Button type="button" variant="ghost" size="sm" onClick={() => setTab("files")}>
              <Paperclip className="mr-1.5 h-3.5 w-3.5" /> Attach files to article
            </Button>
          </div>
        </div>
      )}

      {/* ── AI CHAT TAB ───────────────────────────────────────────────────── */}
      {tab === "ai" && (
        <div>
          {article.sourceKind && (
            <label className="mb-4 flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-secondary/30 px-3 py-2.5">
              <Checkbox
                checked={includeSourceContext}
                onCheckedChange={(checked) => setIncludeSourceContext(checked === true)}
                disabled={streaming}
                className="mt-0.5"
              />
              <span className="min-w-0">
                <span className="block text-xs font-medium text-foreground">
                  Include {article.sourceKind === "podcast" ? "the full transcript" : "the full video"} in this conversation
                </span>
                <span className="block text-[11px] text-muted-foreground mt-0.5">
                  Off by default · may use many input tokens{article.sourceKind === "youtube" ? " · requires a native Gemini Article & Story Chat model" : ""}.
                </span>
              </span>
            </label>
          )}
          {aiLoading ? (
            <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin" /><span>Loading…</span>
            </div>
          ) : (
            <>
              {/* Quick prompts */}
              {aiMessages.length === 0 && !streaming && (
                <div className="mb-4">
                  <p className="text-xs text-muted-foreground mb-2">Quick actions:</p>
                  <div className="flex flex-wrap gap-2">
                    {QUICK_PROMPTS.map((qp) => (
                      <button
                        key={qp.label}
                        onClick={() => sendAiMessage(qp.text)}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-border text-xs font-medium text-muted-foreground hover:text-foreground hover:border-primary/50 hover:bg-secondary/60 transition-colors"
                      >
                        {qp.icon}
                        {qp.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Conversation */}
              {aiMessages.length > 0 && (
                <div className="space-y-0 mb-3 rounded-xl border border-border overflow-hidden divide-y divide-border/50">
                  {aiMessages.map((msg, idx) => (
                    <div key={msg.id || idx} ref={msg.id === targetMessageId ? matchedMessageRef : undefined} tabIndex={msg.id === targetMessageId ? -1 : undefined} className={`flex gap-3 px-4 py-3.5 ${msg.id === targetMessageId ? "ring-2 ring-inset ring-primary/60 bg-primary/5" : msg.role === "assistant" ? "bg-secondary/20" : ""}`}>
                      <div className="flex-shrink-0 mt-0.5">
                        {msg.role === "assistant" ? (
                          <div className="w-6 h-6 rounded-full bg-primary/15 flex items-center justify-center">
                            <Bot className="w-3.5 h-3.5 text-primary" />
                          </div>
                        ) : (
                          <div className="w-6 h-6 rounded-full bg-secondary flex items-center justify-center">
                            <User className="w-3.5 h-3.5 text-muted-foreground" />
                          </div>
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        {msg.role === "assistant" ? (
                          <AIBubble content={msg.content || (streaming && idx === aiMessages.length - 1 ? "" : "…")} />
                        ) : (
                          <p className="text-sm text-foreground leading-relaxed whitespace-pre-wrap">{msg.content}</p>
                        )}
                        {msg.role === "assistant" && streaming && idx === aiMessages.length - 1 && !msg.content && (
                          <div className="flex items-center gap-1.5 text-sm text-muted-foreground py-0.5">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" /><span>Thinking…</span>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Quick prompts also shown as chips below conversation */}
              {aiMessages.length > 0 && !streaming && (
                <div className="flex flex-wrap gap-1.5 mb-3">
                  {QUICK_PROMPTS.map((qp) => (
                    <button
                      key={qp.label}
                      onClick={() => sendAiMessage(qp.text)}
                      className="flex items-center gap-1 px-2 py-1 rounded-full border border-border text-[11px] font-medium text-muted-foreground hover:text-foreground hover:border-primary/50 hover:bg-secondary/60 transition-colors"
                    >
                      {qp.icon}
                      {qp.label}
                    </button>
                  ))}
                </div>
              )}

              <div ref={aiBottomRef} />
            </>
          )}

          {/* Input */}
          <div className="flex gap-2">
            <Textarea
              ref={aiInputRef}
              value={aiInput}
              onChange={e => setAiInput(e.target.value)}
              placeholder="Ask about this article…"
              rows={2}
              className="flex-1 resize-none"
              onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) sendAiMessage(aiInput); }}
            />
            <Button
              size="icon"
              onClick={() => sendAiMessage(aiInput)}
              disabled={streaming || !aiInput.trim()}
              className="self-end h-9 w-9"
            >
              {streaming ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            </Button>
          </div>
          <p className="text-[10px] text-muted-foreground mt-1">⌘+Enter to send</p>
        </div>
      )}
    </div>
  );
}
