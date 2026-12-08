import { errorMessage } from "@/lib/errorMessage";
import { useState, useEffect, useRef, useCallback } from "react";
import { http } from "@/lib/http";
import { getCurrentUser } from "@/lib/auth";
import { Sparkles, Send, Loader2, Trash2, Bot, User, ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { parseMarkdown, sanitizeHtml } from "@/lib/markdownUtils";
import { toast } from "sonner";

interface Message {
  role: "user" | "assistant";
  content: string;
  /** DB comment id — only set for persisted messages */
  id?: string;
  created_at?: string;
}

interface ArticleAIChatProps {
  articleId: string;
  article: {
    title: string;
    url?: string;
    feedTitle?: string;
    publishedAt?: string;
    content?: string | null;
    excerpt?: string | null;
  };
}

const AI_TURN_PREFIX = "🤖 ";
const USER_TURN_PREFIX = "💬 ";
const AI_COMMENT_MARKER = "__ai_chat__";

function isAiChatComment(content: string) {
  return content.startsWith(AI_COMMENT_MARKER);
}

function encodeMessage(role: "user" | "assistant", text: string): string {
  return `${AI_COMMENT_MARKER}${JSON.stringify({ role, text })}`;
}

function decodeMessage(content: string): { role: "user" | "assistant"; text: string } | null {
  if (!content.startsWith(AI_COMMENT_MARKER)) return null;
  try {
    return JSON.parse(content.slice(AI_COMMENT_MARKER.length));
  } catch {
    return null;
  }
}

function AIMessageBubble({ content }: { content: string }) {
  const html = parseMarkdown(content, { breaks: true, gfm: true });
  return (
    <div
      className="prose prose-sm prose-neutral max-w-none text-foreground text-sm leading-relaxed
        [&_p]:mb-2 [&_p]:text-muted-foreground [&_p:last-child]:mb-0
        [&_ul]:text-sm [&_ul]:space-y-0.5 [&_ul]:pl-4 [&_ul]:mb-2 [&_li]:text-muted-foreground
        [&_ol]:pl-4 [&_ol]:mb-2
        [&_h3]:text-sm [&_h3]:font-semibold [&_h3]:text-foreground [&_h3]:mt-3 [&_h3]:mb-1
        [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:text-foreground [&_h2]:mt-3 [&_h2]:mb-1
        [&_strong]:text-foreground [&_em]:text-muted-foreground
        [&_code]:bg-secondary [&_code]:px-1 [&_code]:rounded [&_code]:text-xs [&_code]:font-mono
        [&_blockquote]:border-l-2 [&_blockquote]:border-primary/40 [&_blockquote]:pl-3 [&_blockquote]:italic [&_blockquote]:text-muted-foreground"
      dangerouslySetInnerHTML={{ __html: sanitizeHtml(html, { mode: "ai_markdown" }) }}
    />
  );
}

export default function ArticleAIChat({ articleId, article }: ArticleAIChatProps) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [streaming, setStreaming] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Load conversation from article_comments (ai chat messages are stored with special marker)
  const loadMessages = useCallback(async () => {
    setLoading(true);
    try {
      // Server filters on the __ai_chat__ content marker (kind=ai_chat),
      // ordered created_at ASC.
      const data = await http.get<{ id: string; content: string; created_at: string }[]>(`/api/articles/${articleId}/comments`, {
        query: { kind: "ai_chat" },
      });

      const aiMessages: Message[] = (data || [])
        .filter((c) => isAiChatComment(c.content))
        .map((c) => {
          const decoded = decodeMessage(c.content);
          if (!decoded) return null;
          return {
            id: c.id,
            role: decoded.role,
            content: decoded.text,
            created_at: c.created_at,
          } as Message;
        })
        .filter(Boolean) as Message[];

      setMessages(aiMessages);
    } catch (err) {
      console.error("Failed to load AI chat messages", err);
    } finally {
      setLoading(false);
    }
  }, [articleId]);

  useEffect(() => { loadMessages(); }, [loadMessages]);

  useEffect(() => {
    if (!collapsed) {
      setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 100);
    }
  }, [messages, collapsed]);

  const persistMessage = async (role: "user" | "assistant", text: string): Promise<string | undefined> => {
    try {
      const user = getCurrentUser();
      if (!user) return undefined;
      const data = await http.post<{ id: string }>(`/api/articles/${articleId}/comments`, {
        content: encodeMessage(role, text),
        kind: "ai_chat",
      });
      return data?.id;
    } catch (err) {
      console.error("Failed to persist message", err);
      return undefined;
    }
  };

  const handleSend = async () => {
    const text = input.trim();
    if (!text || streaming) return;

    setInput("");

    // Add user message to UI immediately
    const userMsg: Message = { role: "user", content: text };
    setMessages(prev => [...prev, userMsg]);

    // Persist user message
    const userId = await persistMessage("user", text);
    if (userId) {
      setMessages(prev => prev.map((m, i) => i === prev.length - 1 ? { ...m, id: userId } : m));
    }

    // Build messages array for the API (all existing + new user msg)
    const historyForApi = [...messages, { role: "user" as const, content: text }].slice(-50);

    setStreaming(true);

    // Add empty assistant placeholder
    setMessages(prev => [...prev, { role: "assistant", content: "" }]);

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

        let newline: number;
        while ((newline = buffer.indexOf("\n")) !== -1) {
          let line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          if (line.endsWith("\r")) line = line.slice(0, -1);
          if (!line.startsWith("data:")) continue;
          const json = line.slice(5).trim();
          if (json === "[DONE]") { done = true; break; }
          try {
            const parsed = JSON.parse(json);
            if (parsed.text) {
              accum += parsed.text;
              setMessages(prev => {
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
      console.error("AI chat error:", err);
      toast.error(errorMessage(err) || "AI request failed");
      // Remove the empty assistant placeholder
      setMessages(prev => {
        const next = [...prev];
        if (next[next.length - 1]?.role === "assistant" && !next[next.length - 1].content) {
          next.pop();
        }
        return next;
      });
      setStreaming(false);
      return;
    }

    setStreaming(false);

    // Persist assistant response
    if (accum) {
      const assistantId = await persistMessage("assistant", accum);
      if (assistantId) {
        setMessages(prev => {
          const next = [...prev];
          next[next.length - 1] = { ...next[next.length - 1], id: assistantId };
          return next;
        });
      }
    }
  };

  const handleClearChat = async () => {
    // Delete all AI chat comments for this article (single bulk delete —
    // replaces the old select-ids-then-delete round trip)
    try {
      await http.del(`/api/articles/${articleId}/comments`, { query: { kind: "ai_chat" } });
      setMessages([]);
    } catch (err) {
      console.error("Failed to clear chat", err);
    }
  };

  const hasMessages = messages.length > 0;

  return (
    <div className="mt-6 border border-border rounded-xl overflow-hidden">
      {/* Header */}
      <button
        onClick={() => setCollapsed(!collapsed)}
        className="w-full flex items-center justify-between px-4 py-3 bg-secondary/40 hover:bg-secondary/60 transition-colors text-left"
      >
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-primary" />
          <span className="text-sm font-semibold text-foreground">AI Chat</span>
          {hasMessages && (
            <span className="text-xs bg-primary/15 text-primary px-1.5 py-0.5 rounded-full font-medium">
              {messages.length}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {hasMessages && !collapsed && (
            <button
              onClick={(e) => { e.stopPropagation(); handleClearChat(); }}
              className="p-1 rounded hover:bg-destructive/10 transition-colors"
              title="Clear conversation"
            >
              <Trash2 className="w-3.5 h-3.5 text-muted-foreground hover:text-destructive" />
            </button>
          )}
          {collapsed ? <ChevronDown className="w-4 h-4 text-muted-foreground" /> : <ChevronUp className="w-4 h-4 text-muted-foreground" />}
        </div>
      </button>

      {!collapsed && (
        <div className="flex flex-col">
          {/* Messages */}
          {loading ? (
            <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Loading conversation…</span>
            </div>
          ) : (
            <>
              {hasMessages ? (
                <div className="divide-y divide-border/50">
                  {messages.map((msg, idx) => (
                    <div key={idx} className={`flex gap-3 px-4 py-3.5 ${msg.role === "assistant" ? "bg-secondary/20" : ""}`}>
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
                          <AIMessageBubble content={msg.content || "…"} />
                        ) : (
                          <p className="text-sm text-foreground leading-relaxed whitespace-pre-wrap">{msg.content}</p>
                        )}
                      </div>
                    </div>
                  ))}
                  {streaming && messages[messages.length - 1]?.role === "assistant" && !messages[messages.length - 1]?.content && (
                    <div className="flex gap-3 px-4 py-3.5 bg-secondary/20">
                      <div className="w-6 h-6 rounded-full bg-primary/15 flex items-center justify-center flex-shrink-0 mt-0.5">
                        <Bot className="w-3.5 h-3.5 text-primary" />
                      </div>
                      <div className="flex items-center gap-1.5 text-sm text-muted-foreground py-0.5">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Thinking…</span>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="px-4 py-5 text-center">
                  <p className="text-sm text-muted-foreground">Ask anything about this article — analysis, fact-checking, summaries, related context, or follow-up questions.</p>
                </div>
              )}
              <div ref={bottomRef} />
            </>
          )}

          {/* Input */}
          <div className="flex gap-2 p-3 border-t border-border bg-background">
            <Textarea
              ref={textareaRef}
              value={input}
              onChange={e => setInput(e.target.value)}
              placeholder="Ask about this article…"
              rows={2}
              className="flex-1 resize-none text-sm min-h-0"
              style={{ height: "auto" }}
              onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) handleSend(); }}
            />
            <Button
              size="icon"
              onClick={handleSend}
              disabled={streaming || !input.trim()}
              className="self-end h-9 w-9 flex-shrink-0"
            >
              {streaming ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            </Button>
          </div>
          <p className="text-[10px] text-muted-foreground px-3 pb-2">⌘+Enter to send</p>
        </div>
      )}
    </div>
  );
}
