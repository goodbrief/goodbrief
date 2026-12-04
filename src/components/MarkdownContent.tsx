import { useEffect, useMemo, useState } from "react";
import { addTargetBlank, parseMarkdown, sanitizeHtml } from "@/lib/markdownUtils";
import { createSignedUrl } from "@/lib/storage";
import { renderAgentNewsMarkdown, resolveArticleImages } from "@/lib/agentNewsImages";

export default function MarkdownContent({ markdown, agentNewsArticleId }: { markdown: string; agentNewsArticleId?: string }) {
  return agentNewsArticleId
    ? <AgentNewsMarkdown key={agentNewsArticleId} articleId={agentNewsArticleId} markdown={markdown} />
    : <NoteMarkdownContent markdown={markdown} />;
}

function AgentNewsMarkdown({ articleId, markdown }: { articleId: string; markdown: string }) {
  const initial = useMemo(() => renderAgentNewsMarkdown(markdown), [markdown]);
  const [resolved, setResolved] = useState<{ initial: typeof initial; html: string }>();

  useEffect(() => {
    if (!initial.targets.size) return;
    const controller = new AbortController();
    resolveArticleImages(articleId, initial.targets, controller.signal).then(urls => {
      if (!controller.signal.aborted && urls.size) {
        setResolved({ initial, html: renderAgentNewsMarkdown(markdown, urls).html });
      }
    });
    return () => controller.abort();
  }, [articleId, initial, markdown]);

  return <MarkdownBody html={resolved?.initial === initial ? resolved.html : initial.html} />;
}

// Custom scheme stored in DB: attachment://note-attachments/{storagePath}
const ATTACHMENT_RE = /attachment:\/\/([^/]+)\/(.+)/;
const SIGNED_URL_TTL = 60 * 60; // 1 hour — fresh on every note open

function NoteMarkdownContent({ markdown }: { markdown: string }) {
  const [resolvedMarkdown, setResolvedMarkdown] = useState(markdown);

  useEffect(() => {
    if (!markdown) return;

    // Find all attachment:// references
    const refs: { full: string; bucket: string; path: string }[] = [];
    const re = /!?\[[^\]]*\]\((attachment:\/\/[^)]+)\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(markdown)) !== null) {
      const match = ATTACHMENT_RE.exec(m[1]);
      if (match) refs.push({ full: m[1], bucket: match[1], path: match[2] });
    }

    if (refs.length === 0) {
      setResolvedMarkdown(markdown);
      return;
    }

    // Batch-create signed URLs (1 h TTL, ownership enforced server-side)
    Promise.all(
      refs.map(async (ref) => {
        const { data, error } = await createSignedUrl(ref.bucket, ref.path, SIGNED_URL_TTL);
        return { ref, url: error ? null : data?.signedUrl ?? null };
      })
    ).then((results) => {
      let resolved = markdown;
      for (const { ref, url } of results) {
        if (url) resolved = resolved.split(ref.full).join(url);
      }
      setResolvedMarkdown(resolved);
    });
  }, [markdown]);

  const html = useMemo(() => {
    if (!resolvedMarkdown) return "";
    return parseMarkdown(resolvedMarkdown);
  }, [resolvedMarkdown]);

  return <MarkdownBody html={html} />;
}

function MarkdownBody({ html }: { html: string }) {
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
      dangerouslySetInnerHTML={{ __html: sanitizeHtml(addTargetBlank(html)) }}
    />
  );
}
