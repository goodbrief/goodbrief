import { useEffect, useMemo, useState } from "react";
import { parseMarkdown, sanitizeHtml, type SanitizeHtmlMode } from "@/lib/markdownUtils";
import { createSignedUrl } from "@/lib/storage";
import { renderAgentNewsMarkdown, resolveArticleImages } from "@/lib/agentNewsImages";

export default function MarkdownContent({ markdown, agentNewsArticleId, aiOnly }: { markdown: string; agentNewsArticleId?: string; aiOnly?: boolean }) {
  if (agentNewsArticleId) return <AgentNewsMarkdown key={agentNewsArticleId} articleId={agentNewsArticleId} markdown={markdown} />;
  if (aiOnly) return <MarkdownBody html={markdown ? parseMarkdown(markdown) : ""} mode="ai_markdown" />;
  return <NoteMarkdownContent markdown={markdown} />;
}

function AgentNewsMarkdown({ articleId, markdown }: { articleId: string; markdown: string }) {
  const initial = useMemo(() => renderAgentNewsMarkdown(markdown), [markdown]);
  const [resolved, setResolved] = useState<{ initial: typeof initial; html: string; allowedImageUrls: ReadonlySet<string> }>();

  useEffect(() => {
    if (!initial.targets.size) return;
    const controller = new AbortController();
    resolveArticleImages(articleId, initial.targets, controller.signal).then(urls => {
      if (!controller.signal.aborted && urls.size) {
        setResolved({ initial, html: renderAgentNewsMarkdown(markdown, urls).html, allowedImageUrls: new Set(urls.values()) });
      }
    });
    return () => controller.abort();
  }, [articleId, initial, markdown]);

  const active = resolved?.initial === initial ? resolved : undefined;
  return <MarkdownBody html={active ? active.html : initial.html} mode="ai_markdown" allowedImageUrls={active?.allowedImageUrls} />;
}

// Custom scheme stored in DB: attachment://note-attachments/{storagePath}
const ATTACHMENT_RE = /attachment:\/\/([^/]+)\/(.+)/;
const SIGNED_URL_TTL = 60 * 60; // 1 hour — fresh on every note open

function NoteMarkdownContent({ markdown }: { markdown: string }) {
  const [state, setState] = useState<{ source: string; resolvedMarkdown: string; allowedImageUrls?: ReadonlySet<string> }>({
    source: markdown,
    resolvedMarkdown: markdown,
  });

  useEffect(() => {
    let cancelled = false;
    if (!markdown) {
      setState({ source: markdown, resolvedMarkdown: "" });
      return;
    }

    // Find all attachment:// references
    const refs: { full: string; bucket: string; path: string }[] = [];
    const re = /!?\[[^\]]*\]\((attachment:\/\/[^)]+)\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(markdown)) !== null) {
      const match = ATTACHMENT_RE.exec(m[1]);
      if (match) refs.push({ full: m[1], bucket: match[1], path: match[2] });
    }

    if (refs.length === 0) {
      setState({ source: markdown, resolvedMarkdown: markdown });
      return;
    }

    // Batch-create signed URLs (1 h TTL, ownership enforced server-side)
    Promise.all(
      refs.map(async (ref) => {
        const { data, error } = await createSignedUrl(ref.bucket, ref.path, SIGNED_URL_TTL);
        return { ref, url: error ? null : data?.signedUrl ?? null };
      })
    ).then((results) => {
      if (cancelled) return;
      let resolved = markdown;
      const allowedImageUrls = new Set<string>();
      for (const { ref, url } of results) {
        if (url) {
          resolved = resolved.split(ref.full).join(url);
          allowedImageUrls.add(url);
        }
      }
      setState({ source: markdown, resolvedMarkdown: resolved, allowedImageUrls });
    });

    return () => { cancelled = true; };
  }, [markdown]);

  const activeMarkdown = state.source === markdown ? state.resolvedMarkdown : markdown;
  const activeAllowed = state.source === markdown ? state.allowedImageUrls : undefined;
  const html = useMemo(() => (activeMarkdown ? parseMarkdown(activeMarkdown) : ""), [activeMarkdown]);

  return <MarkdownBody html={html} mode="ai_markdown" allowedImageUrls={activeAllowed} />;
}

function MarkdownBody({ html, mode, allowedImageUrls }: { html: string; mode: SanitizeHtmlMode; allowedImageUrls?: ReadonlySet<string> }) {
  return (
    <div
      className="prose prose-neutral max-w-none font-sans text-base leading-[1.8] text-foreground
        overflow-x-hidden
        [&_*]:max-w-full
        [&_img]:h-auto [&_img]:rounded-lg [&_img]:my-4 [&_img]:shadow-sm
        [&_h1]:font-serif [&_h1]:text-2xl [&_h1]:font-bold [&_h1]:mt-8 [&_h1]:mb-3 [&_h1]:text-foreground
        [&_h2]:font-serif [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:mt-6 [&_h2]:mb-2 [&_h2]:text-foreground
        [&_h3]:font-semibold [&_h3]:text-lg [&_h3]:mt-5 [&_h3]:mb-2 [&_h3]:text-foreground
        [&_p]:mb-4 [&_p]:text-article-excerpt
        [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:mb-4 [&_li]:mb-1 [&_li]:text-article-excerpt
        [&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:mb-4
        [&_blockquote]:border-l-4 [&_blockquote]:border-primary/40 [&_blockquote]:pl-4 [&_blockquote]:italic [&_blockquote]:text-muted-foreground [&_blockquote]:my-4
        [&_code]:bg-secondary [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:rounded [&_code]:text-sm [&_code]:font-mono
        [&_pre]:bg-secondary [&_pre]:p-4 [&_pre]:rounded-lg [&_pre]:overflow-x-auto [&_pre]:mb-4
        [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2
        [&_hr]:border-border [&_hr]:my-6
        [&_strong]:text-foreground [&_em]:text-muted-foreground"
      dangerouslySetInnerHTML={{ __html: sanitizeHtml(html, { mode, allowedImageUrls }) }}
    />
  );
}
