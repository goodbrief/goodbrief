import { errorMessage } from "@/lib/errorMessage";
import { useState, useEffect, useRef, useCallback } from "react";
import { updateStory } from "@/lib/storiesApi";
import { http } from "@/lib/http";
import {
  Sparkles, Send, Loader2, Trash2, Bot, User,
  ShieldCheck, FileText, Lightbulb, Globe, TrendingUp,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { parseMarkdown, sanitizeHtml } from "@/lib/markdownUtils";
import { toast } from "sonner";
import type { Story } from "@/types/stories";

// ─── Types ────────────────────────────────────────────────────────────────────

interface StoryProposal {
  story_id: string;
  expected_version: number;
  action: "edit" | "delete" | "check_now" | "none";
  changes?: Parameters<typeof updateStory>[1];
  explanation: string;
  suggestions?: string[];
  diff: { field: string; before: unknown; after: unknown }[];
}

interface AIMessage {
  role: "user" | "assistant";
  content: string;
  id?: string;
}

interface StoryArticleContext {
  content_source: string | null;
  feed_type: string | null;
}

interface Props {
  story: Story;
  articles: StoryArticleContext[];
  onStoryUpdated?: () => void;
}

// (no encoding helpers needed — dedicated table with role column)

const QUICK_PROMPTS = [
  { icon: <FileText className="w-3.5 h-3.5" />, label: "Summarize story", text: "Give me a concise summary of this story — what has happened so far, key developments, and current status." },
  { icon: <TrendingUp className="w-3.5 h-3.5" />, label: "Key trends", text: "What are the key trends or patterns emerging across the articles in this story? What's the trajectory?" },
  { icon: <Lightbulb className="w-3.5 h-3.5" />, label: "Key insights", text: "What are the most important insights or takeaways from everything collected in this story so far?" },
  { icon: <Globe className="w-3.5 h-3.5" />, label: "Broader context", text: "Put this story in broader context. What's the background, and what are the wider implications of the developments tracked here?" },
  { icon: <ShieldCheck className="w-3.5 h-3.5" />, label: "Fact-check", text: "Review the key claims across the articles in this story. What checks out, what's unverified or contested?" },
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

export default function StoryAIChat({ story, articles, onStoryUpdated }: Props) {
  const [editMode,setEditMode]=useState(false),[proposal,setProposal]=useState<StoryProposal | null>(null),[deleteName,setDeleteName]=useState('');
  const [applying,setApplying]=useState(false);
  const activeStory=useRef(story.id);activeStory.current=story.id;
  const applyProposal=async()=>{
    if(!proposal||proposal.story_id!==story.id)return;setApplying(true);
    try {
      if(proposal.action==='edit')await updateStory(story.id,{...proposal.changes,expected_version:proposal.expected_version});
      else if(proposal.action==='check_now')await http.post(`/api/stories/${story.id}/run`,{request_id:crypto.randomUUID()});
      else if(proposal.action==='delete'){
        if(deleteName!==story.name||!window.confirm('Permanently delete this story and its tracking history?'))return;
        await http.del(`/api/stories/${story.id}`);
      }
      await persistMsg('assistant','Confirmed: '+proposal.explanation);setProposal(null);setDeleteName('');onStoryUpdated?.();toast.success('Story action completed');
    }catch(e: unknown){toast.error(errorMessage(e));}finally{setApplying(false);}
  };
  const [instructionDraft,setInstructionDraft]=useState<string|null>(null);
  const [savingInstructions,setSavingInstructions]=useState(false);
  const applyInstructions=async()=>{
    if(instructionDraft===null)return;setSavingInstructions(true);
    try{
      await updateStory(story.id,{research_config:{...story.researchConfig,instructions:instructionDraft},expected_version:story.configVersion});
      setInstructionDraft(null);onStoryUpdated?.();toast.success('Future monitoring instructions saved');
    }catch(e: unknown){toast.error(errorMessage(e));}finally{setSavingInstructions(false);}
  };
  const [messages, setMessages] = useState<AIMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [includeFullSources, setIncludeFullSources] = useState(false);
  const [includeYouTubeVideos, setIncludeYouTubeVideos] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const podcastCount = articles.filter(article =>
    article.content_source === "podcast" || article.feed_type === "podcast"
  ).length;
  const youtubeCount = articles.filter(article =>
    article.content_source === "youtube" || article.feed_type === "youtube"
  ).length;

  // ── Load messages ────────────────────────────────────────────────────────────
  const loadMessages = useCallback(async () => {
    setLoading(true);
    try {
      // Ordered created_at ASC server-side
      const data = await http.get<AIMessage[]>(`/api/stories/${story.id}/chat`);
      const msgs: AIMessage[] = (data || []).map((r) => ({
        id: r.id,
        role: r.role as "user" | "assistant",
        content: r.content,
      }));
      if(activeStory.current===story.id)setMessages(msgs);
    } catch (err) { console.error("Failed to load story chat", err); }
    finally { setLoading(false); }
  }, [story.id]);

  useEffect(() => {
    setProposal(null);setDeleteName('');setInstructionDraft(null);setStreaming(false);setInput('');
    setIncludeFullSources(false);
    setIncludeYouTubeVideos(false);
    loadMessages();
  }, [loadMessages]);

  const prevMessageCountRef = useRef(0);
  useEffect(() => {
    const prev = prevMessageCountRef.current;
    const curr = messages.length;
    prevMessageCountRef.current = curr;
    // Only scroll when a new message is actually added (not on initial load)
    if (curr > prev && prev > 0) {
      setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 80);
    }
  }, [messages]);

  // ── Persist a message ────────────────────────────────────────────────────────
  const persistMsg = async (role: "user" | "assistant", text: string) => {
    try {
      // user_id is set server-side from the auth context
      const data = await http.post<{ id: string }>(`/api/stories/${story.id}/chat`, { role, content: text });
      return data?.id as string | undefined;
    } catch { return undefined; }
  };

  // ── Send message ──────────────────────────────────────────────────────────────
  const sendMessage = async (text: string) => {
    if (!text.trim() || streaming) return;
    setStreaming(true);
    setInput("");

    const userMsg: AIMessage = { role: "user", content: text };
    setMessages(prev => [...prev, userMsg]);
    const userId = await persistMsg("user", text);
    if (userId) setMessages(prev => prev.map((m, i) => i === prev.length - 1 ? { ...m, id: userId } : m));

    if(editMode){
      setStreaming(true);
      try{
        const pending=proposal&&Object.keys(proposal.changes||{}).length?{changes:proposal.changes,expected_version:proposal.expected_version}:undefined;
        const next=await http.post<StoryProposal>(`/api/stories/${story.id}/chat/propose`,{request:text,...(pending?{pending}:{})});
        if(activeStory.current!==story.id)return;
        setProposal(next);setMessages(prev=>[...prev,{role:"assistant",content:next.explanation}]);
        await persistMsg("assistant",next.explanation);
      }catch(e: unknown){toast.error(errorMessage(e));}finally{setStreaming(false);}
      return;
    }
    const historyForApi = [...messages, { role: "user" as const, content: text }].slice(-50);
    setStreaming(true);
    setMessages(prev => [...prev, { role: "assistant", content: "" }]);

    let accum = "";
    try {
      const apiUrl = import.meta.env.VITE_API_URL || "";
      const { getIdToken } = await import("@/lib/firebase-auth");
      const token = await getIdToken();

      const resp = await fetch(`${apiUrl}/api/stories/${story.id}/chat/respond`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          messages: historyForApi,
          includeFullSources,
          includeYouTubeVideos,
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
      toast.error(errorMessage(err) || "AI request failed");
      setMessages(prev => {
        const next = [...prev];
        if (next[next.length - 1]?.role === "assistant" && !next[next.length - 1].content) next.pop();
        return next;
      });
      setStreaming(false);
      return;
    }

    setStreaming(false);
    if (accum) {
      const assistantId = await persistMsg("assistant", accum);
      if (assistantId) {
        setMessages(prev => {
          const next = [...prev];
          next[next.length - 1] = { ...next[next.length - 1], id: assistantId };
          return next;
        });
      }
    }
  };

  const handleClear = async () => {
    try {
      await http.del(`/api/stories/${story.id}/chat`);
      setMessages([]);
    } catch (err) { console.error("Failed to clear story chat", err); }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground justify-center">
        <Loader2 className="w-4 h-4 animate-spin" /><span>Loading…</span>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Clear button */}
      {messages.length > 0 && (
        <div className="flex justify-end">
          <button
            onClick={handleClear}
            className="flex items-center gap-1.5 px-2 py-1 rounded text-xs text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
            title="Clear conversation"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear
          </button>
        </div>
      )}

      {/* Quick prompts */}
      {messages.length === 0 && !streaming && (
        <div className="mb-4">
          <p className="text-xs text-muted-foreground mb-2">Quick actions:</p>
          <div className="flex flex-wrap gap-2">
            {QUICK_PROMPTS.map((qp) => (
              <button
                key={qp.label}
                onClick={() => sendMessage(qp.text)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-border text-xs font-medium text-muted-foreground hover:text-foreground hover:border-primary/50 hover:bg-secondary/60 transition-colors"
              >
                {qp.icon}
                {qp.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3 mb-4">
        <Button size="sm" variant={!editMode?'secondary':'ghost'} disabled={streaming} onClick={()=>{setEditMode(false);setProposal(null);}}>Discuss story</Button>
        <Button size="sm" variant={editMode?'secondary':'ghost'} disabled={streaming} onClick={()=>setEditMode(true)}>Edit story with chat</Button>
        <p className="text-xs text-muted-foreground">{editMode?'Describe changes to any monitoring setting or chart. Review before applying.':'Discuss evidence; settings stay unchanged.'}</p>
      </div>
      {proposal&&<section className="rounded-lg border border-border p-4 mb-4 space-y-3">
        <h3 className="font-semibold">{proposal.action==='none'?'Clarification needed':'Review proposed action'}</h3>
        <AIBubble content={proposal.explanation}/>
        {proposal.action==='edit'&&typeof proposal.changes?.description==='string'&&<label className="block text-sm font-medium">Proposed monitoring prompt<Textarea className="mt-2" rows={8} maxLength={10000} disabled={streaming||applying} value={proposal.changes.description} onChange={e=>setProposal((p) =>({...p,changes:{...p.changes,description:e.target.value},diff:p.diff.map((d) =>d.field==='description'?{...d,after:e.target.value}:d)}))}/><span className="block mt-1 text-xs text-muted-foreground">Editable before applying. This text is saved verbatim, not rewritten.</span></label>}
        {!!proposal.suggestions?.length&&<div className="flex flex-wrap gap-2">{proposal.suggestions.map((reply:string)=><Button key={reply} size="sm" variant="outline" className="h-auto whitespace-normal" disabled={streaming||applying} onClick={()=>sendMessage(reply)}>{reply}</Button>)}</div>}
        {proposal.diff?.map((d) =><details key={d.field}><summary className="text-sm cursor-pointer">{d.field.replace(/_/g,' ')}</summary><div className="grid md:grid-cols-2 gap-3 text-xs mt-2"><div><p className="font-medium">Current</p><pre className="whitespace-pre-wrap break-words">{JSON.stringify(d.before,null,2)}</pre></div><div><p className="font-medium">Proposed</p><pre className="whitespace-pre-wrap break-words">{JSON.stringify(d.after,null,2)}</pre></div></div></details>)}
        {proposal.action==='delete'&&<label className="block text-sm">Type “{story.name}” to confirm deletion<Textarea value={deleteName} onChange={e=>setDeleteName(e.target.value)}/></label>}
        {proposal.action!=='none'&&<Button disabled={streaming||applying||(proposal.action==='delete'&&deleteName!==story.name)} variant={proposal.action==='delete'?'destructive':'default'} onClick={applyProposal}>{proposal.action==='edit'?'Apply changes':proposal.action==='delete'?'Delete permanently':'Run check now'}</Button>}
        <Button variant="ghost" disabled={streaming||applying} onClick={()=>setProposal(null)}>Dismiss</Button>
      </section>}
      {instructionDraft!==null&&<section className="border border-border rounded-lg p-4 mb-4 space-y-3">
        <h3 className="font-medium">Review instructions for future checks</h3>
        <p className="text-sm text-muted-foreground">Only saved instructions change the monitoring brief. This does not change your schedule or source permissions.</p>
        <Textarea aria-label="Future monitoring instructions" rows={6} maxLength={20000} value={instructionDraft} onChange={e=>setInstructionDraft(e.target.value)}/>
        <Button disabled={savingInstructions} onClick={applyInstructions}>Save instructions</Button>
        <Button variant="ghost" onClick={()=>setInstructionDraft(null)}>Cancel</Button>
      </section>}
      {/* Conversation */}
      {messages.length > 0 && (
        <div className="space-y-0 mb-3 rounded-xl border border-border overflow-hidden divide-y divide-border/50">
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
                  <AIBubble content={msg.content || (streaming && idx === messages.length - 1 ? "" : "…")} />
                ) : (
                  <div><p className="text-sm text-foreground leading-relaxed whitespace-pre-wrap">{msg.content}</p>
                  {!streaming&&<button className="text-xs text-primary mt-2" onClick={()=>setInstructionDraft([story.researchConfig?.instructions,msg.content].filter(Boolean).join('\n\n'))}>Use as monitoring instruction…</button>}</div>
                )}
                {msg.role === "assistant" && streaming && idx === messages.length - 1 && !msg.content && (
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
      {messages.length > 0 && !streaming && (
        <div className="flex flex-wrap gap-1.5 mb-3">
          {QUICK_PROMPTS.map((qp) => (
            <button
              key={qp.label}
              onClick={() => sendMessage(qp.text)}
              className="flex items-center gap-1 px-2 py-1 rounded-full border border-border text-[11px] font-medium text-muted-foreground hover:text-foreground hover:border-primary/50 hover:bg-secondary/60 transition-colors"
            >
              {qp.icon}
              {qp.label}
            </button>
          ))}
        </div>
      )}

      <div ref={bottomRef} />

      {articles.length > 0 && (
        <div className="rounded-lg border border-border bg-secondary/20 px-3 py-2.5 space-y-2">
          <label className="flex items-start gap-2 cursor-pointer">
            <Checkbox
              checked={includeFullSources}
              onCheckedChange={checked => setIncludeFullSources(checked === true)}
              disabled={streaming}
              className="mt-0.5"
            />
            <span className="text-xs leading-relaxed">
              <span className="font-medium text-foreground">Include complete linked source text</span>
              <span className="block text-muted-foreground">
                Adds full article/newsletter text{podcastCount > 0 ? ` and available podcast transcripts (${podcastCount})` : ""}. Can use many tokens.
              </span>
            </span>
          </label>
          {youtubeCount > 0 && (
            <label className="flex items-start gap-2 cursor-pointer">
              <Checkbox
                checked={includeYouTubeVideos}
                onCheckedChange={checked => setIncludeYouTubeVideos(checked === true)}
                disabled={streaming}
                className="mt-0.5"
              />
              <span className="text-xs leading-relaxed">
                <span className="font-medium text-foreground">Include linked YouTube videos ({youtubeCount})</span>
                <span className="block text-muted-foreground">Attaches the full native videos. Requires a direct Gemini Article & Story Chat model and can use many tokens.</span>
              </span>
            </label>
          )}
          <p className="text-[10px] leading-relaxed text-muted-foreground">
            Discussion uses the saved story understanding and linked source summaries within the context limit. {story.researchConfig?.sources==='library'?'Web search is off for this story.':'Web search follows this story’s source setting.'} Editing uses configuration and recent conversation only.
          </p>
        </div>
      )}

      {/* Input */}
      <div className="flex gap-2">
        <Textarea
          value={input}
          onChange={e => setInput(e.target.value)}
          placeholder={editMode?`Describe changes to "${story.name}"…`:`Ask about "${story.name}"…`}
          rows={2}
          className="flex-1 resize-none"
          onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) sendMessage(input); }}
        />
        <Button
          size="icon"
          aria-label="Send message"
          onClick={() => sendMessage(input)}
          disabled={streaming || !input.trim()}
          className="self-end h-9 w-9"
        >
          {streaming ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
        </Button>
      </div>
      <p className="text-[10px] text-muted-foreground">⌘+Enter to send</p>
    </div>
  );
}
