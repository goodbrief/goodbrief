import { Modal } from "@/components/ui/modal";
import { useState } from "react";
import { Play, Repeat2, Quote, MessageCircle, ArrowRight } from "lucide-react";

// ── Types ───────────────────────────────────────────────────────────────────

export interface XMediaItem {
  type: string;
  url?: string;
  preview_image_url?: string;
  variants?: { url: string; content_type: string; bit_rate?: number }[];
  width?: number;
  height?: number;
}

export interface XMeta {
  type: "tweet" | "retweet" | "quote" | "thread" | "reply";
  rt_author_name?: string;
  rt_author_username?: string;
  rt_original_text?: string;
  rt_original_media?: XMediaItem[];
  quoted_tweet?: {
    id: string;
    text: string;
    author_name: string | null;
    author_username: string | null;
    media: XMediaItem[];
  };
  reply_to_username?: string;
  thread_tweets?: {
    id: string;
    text: string;
    created_at: string;
    media: XMediaItem[];
  }[];
}

// ── Helpers ──────────────────────────────────────────────────────────────────

export function parseXMeta(content: string | null | undefined): XMeta | null {
  if (!content) return null;
  const match = content.match(/<!--x-meta:(.*?)-->/s);
  if (!match) return null;
  try { return JSON.parse(match[1]); } catch { return null; }
}

export function parseXMedia(content: string | null | undefined): XMediaItem[] {
  if (!content) return [];
  const match = content.match(/<!--x-media:(.*?)-->/s);
  if (!match) return [];
  try { return JSON.parse(match[1]); } catch { return []; }
}

export function stripXComments(content: string | null | undefined): string {
  if (!content) return "";
  return content
    .replace(/<!--x-meta:.*?-->/s, "")
    .replace(/<!--x-media:.*?-->/s, "")
    .trim();
}

function getBestVideoUrl(m: XMediaItem): string | null {
  if (!m.variants?.length) return null;
  const mp4s = m.variants.filter(v => v.content_type === "video/mp4");
  if (!mp4s.length) return m.variants[0]?.url ?? null;
  return mp4s.sort((a, b) => (b.bit_rate ?? 0) - (a.bit_rate ?? 0))[0].url;
}

// ── Media grid ────────────────────────────────────────────────────────────────

function MediaGrid({ media, compact = false }: { media: XMediaItem[]; compact?: boolean }) {
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  if (!media.length) return null;

  const photos = media.filter(m => m.type === "photo" && m.url);
  const videos = media.filter(m => (m.type === "video" || m.type === "animated_gif") && (m.variants?.length || m.preview_image_url));

  return (
    <div className={compact ? "mt-2" : "mt-3"}>
      {photos.length > 0 && (
        <div className={`grid gap-1 rounded-xl overflow-hidden ${
          photos.length === 1 ? "grid-cols-1" :
          photos.length === 2 ? "grid-cols-2" :
          photos.length === 3 ? "grid-cols-3" : "grid-cols-2"
        }`}>
          {photos.map((m, i) => (
            <button
              key={i}
              onClick={() => setLightboxSrc(m.url!)}
              className="relative overflow-hidden bg-secondary block"
              style={{ aspectRatio: photos.length === 1 ? "16/9" : "1/1" }}
            >
              <img
                src={m.url}
                alt={`Image ${i + 1}`}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover hover:opacity-90 transition-opacity"
              />
            </button>
          ))}
        </div>
      )}

      {videos.map((m, i) => {
        const videoUrl = getBestVideoUrl(m);
        const isGif = m.type === "animated_gif";
        return (
          <div key={i} className={`${photos.length ? "mt-1" : ""} rounded-xl overflow-hidden bg-secondary relative`}
            style={{ aspectRatio: "16/9" }}>
            {videoUrl ? (
              <video
                src={videoUrl}
                poster={m.preview_image_url}
                controls={!isGif}
                autoPlay={isGif}
                loop={isGif}
                muted={isGif}
                playsInline
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="relative w-full h-full">
                <img src={m.preview_image_url} alt="Video" referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                <div className="absolute inset-0 flex items-center justify-center bg-black/30">
                  <div className="w-10 h-10 rounded-full bg-background/80 flex items-center justify-center">
                    <Play className="w-4 h-4 text-foreground ml-0.5" />
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {lightboxSrc && (
        <Modal label="Image preview" onClose={() => setLightboxSrc(null)}><div
          className="fixed inset-0 z-[100] bg-black/90 flex items-center justify-center p-4 cursor-zoom-out"
          onClick={() => setLightboxSrc(null)}
        >
          <img src={lightboxSrc} alt="Full size" referrerPolicy="no-referrer" className="max-w-full max-h-full object-contain rounded-lg" />
        </div></Modal>
      )}
    </div>
  );
}

// ── Quoted tweet card ────────────────────────────────────────────────────────

function QuotedTweetCard({ qt }: { qt: NonNullable<XMeta["quoted_tweet"]> }) {
  return (
    <div className="mt-3 border border-border rounded-xl p-3 bg-secondary/30 text-sm">
      {(qt.author_name || qt.author_username) && (
        <div className="flex items-center gap-1.5 mb-1.5">
          <span className="font-semibold text-foreground text-xs">{qt.author_name}</span>
          {qt.author_username && (
            <span className="text-muted-foreground text-xs">@{qt.author_username}</span>
          )}
        </div>
      )}
      <p className="text-foreground/90 leading-relaxed whitespace-pre-wrap break-words">{qt.text}</p>
      {qt.media?.length > 0 && <MediaGrid media={qt.media} compact />}
    </div>
  );
}

// ── Thread view ───────────────────────────────────────────────────────────────

function ThreadView({ tweets, username }: {
  tweets: NonNullable<XMeta["thread_tweets"]>;
  username?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? tweets : tweets.slice(0, 3);
  const hasMore = tweets.length > 3;

  return (
    <div className="space-y-0">
      {visible.map((t, i) => {
        const isLast = i === visible.length - 1;
        return (
          <div key={t.id} className="flex gap-3">
            {/* Thread line */}
            <div className="flex flex-col items-center flex-shrink-0 w-5">
              <div className="w-0.5 bg-border mt-1 flex-1" style={{ minHeight: isLast ? 0 : "100%" }} />
            </div>
            <div className={`flex-1 pb-4 ${isLast ? "" : ""}`}>
              <p className="text-foreground/90 text-sm leading-relaxed whitespace-pre-wrap break-words">{t.text}</p>
              {t.media?.length > 0 && <MediaGrid media={t.media} compact />}
            </div>
          </div>
        );
      })}
      {hasMore && !expanded && (
        <button
          onClick={() => setExpanded(true)}
          className="flex items-center gap-1.5 text-xs text-primary hover:underline ml-8 -mt-2 pb-2"
        >
          <ArrowRight className="w-3.5 h-3.5" />
          Show {tweets.length - 3} more in thread
        </button>
      )}
    </div>
  );
}

// ── Main XPostView ────────────────────────────────────────────────────────────

interface XPostViewProps {
  content: string | null | undefined;
  /** The feed username (without @) */
  username?: string;
}

export default function XPostView({ content, username }: XPostViewProps) {
  const meta = parseXMeta(content);
  const ownMedia = parseXMedia(content);
  const text = stripXComments(content);

  if (!meta) {
    // Legacy post — no metadata, just render text + media
    return (
      <div>
        <p className="text-foreground/90 text-base leading-relaxed whitespace-pre-wrap break-words">{text}</p>
        {ownMedia.length > 0 && <MediaGrid media={ownMedia} />}
      </div>
    );
  }

  // ── Retweet ──────────────────────────────────────────────────────────────

  if (meta.type === "retweet") {
    return (
      <div>
        {/* RT attribution header */}
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-3">
          <Repeat2 className="w-3.5 h-3.5" />
          <span>
            <span className="font-medium text-foreground">@{username}</span> retweeted
          </span>
        </div>
        {/* Original tweet */}
        <div className="border border-border rounded-xl p-4 bg-secondary/20">
          {(meta.rt_author_name || meta.rt_author_username) && (
            <div className="flex items-center gap-1.5 mb-2">
              <span className="font-semibold text-sm text-foreground">{meta.rt_author_name}</span>
              {meta.rt_author_username && (
                <span className="text-xs text-muted-foreground">@{meta.rt_author_username}</span>
              )}
            </div>
          )}
          <p className="text-foreground/90 text-sm leading-relaxed whitespace-pre-wrap break-words">
            {meta.rt_original_text || text}
          </p>
          {(meta.rt_original_media?.length ?? 0) > 0 && (
            <MediaGrid media={meta.rt_original_media!} compact />
          )}
          {ownMedia.length > 0 && !meta.rt_original_media?.length && (
            <MediaGrid media={ownMedia} compact />
          )}
        </div>
      </div>
    );
  }

  // ── Thread ───────────────────────────────────────────────────────────────

  if (meta.type === "thread" && meta.thread_tweets?.length) {
    return (
      <div>
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-3">
          <MessageCircle className="w-3.5 h-3.5" />
          <span className="font-medium">Thread · {meta.thread_tweets.length} posts</span>
        </div>
        <ThreadView tweets={meta.thread_tweets} username={username} />
        {/* If there's also own media on the root article level */}
        {ownMedia.length > 0 && <MediaGrid media={ownMedia} />}
      </div>
    );
  }

  // ── Quote tweet ──────────────────────────────────────────────────────────

  if (meta.type === "quote") {
    return (
      <div>
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-2">
          <Quote className="w-3.5 h-3.5" />
          <span>Quote tweet</span>
        </div>
        <p className="text-foreground/90 text-base leading-relaxed whitespace-pre-wrap break-words mb-1">
          {text}
        </p>
        {ownMedia.length > 0 && <MediaGrid media={ownMedia} />}
        {meta.quoted_tweet && <QuotedTweetCard qt={meta.quoted_tweet} />}
      </div>
    );
  }

  // ── Reply (self-reply shown as simple post with context label) ────────────

  if (meta.type === "reply" && meta.reply_to_username) {
    return (
      <div>
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-2">
          <MessageCircle className="w-3.5 h-3.5" />
          <span>Replying to <span className="text-primary">@{meta.reply_to_username}</span></span>
        </div>
        <p className="text-foreground/90 text-base leading-relaxed whitespace-pre-wrap break-words">
          {text}
        </p>
        {ownMedia.length > 0 && <MediaGrid media={ownMedia} />}
      </div>
    );
  }

  // ── Regular tweet ────────────────────────────────────────────────────────

  return (
    <div>
      <p className="text-foreground/90 text-base leading-relaxed whitespace-pre-wrap break-words">
        {text}
      </p>
      {ownMedia.length > 0 && <MediaGrid media={ownMedia} />}
      {meta.quoted_tweet && <QuotedTweetCard qt={meta.quoted_tweet} />}
    </div>
  );
}
