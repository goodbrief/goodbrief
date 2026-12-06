import type { EnrichmentResponse } from "@/types/stories";
import type { ArticleRow } from "@/types/apiRows";
import { errorMessage } from "@/lib/errorMessage";
import { isClassifiedsFeed, newsletterFor } from "@/adapters/registry";
import { isSettingsPanel } from "@/lib/settingsNavigation";
import { useNavigationPreferences } from "@/hooks/useNavigationPreferences";
import { useState, useEffect, useCallback, useRef, useMemo, lazy, Suspense, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Menu, RefreshCw, Tag as TagIcon, TrendingUp, Link as LinkIcon } from "lucide-react";
import { useSwipe } from "@/hooks/useSwipe";
import { usePullToRefresh } from "@/hooks/usePullToRefresh";
import { useAuth } from "@/hooks/useAuth";
import { useAppAppearance } from "@/hooks/useAppAppearance";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import AuthPage from "@/pages/Auth";
import AccountSecurityGate from "@/components/AccountSecurityGate";
import PendingApproval from "@/components/PendingApproval";
import EmailVerification from "@/components/EmailVerification";
import FeedSidebar from "@/components/FeedSidebar";
import ArticleList from "@/components/ArticleList";
import ArticleView from "@/components/ArticleView";
import StoryTimeline from "@/components/stories/StoryTimeline";
import WhatsNew from "@/components/WhatsNew";
import SearchResultsView from "@/components/SearchResultsView";
import { useArticleSearch } from "@/hooks/useArticleSearch";
import ByokOnboarding from "@/components/ByokOnboarding";
import TopStoriesView from "@/components/TopStoriesView";
import { fetchArticles, fetchFeeds, fetchTags, syncAllFeeds, syncSingleFeed, updateArticle, fetchTopStories, triggerTopStoriesCluster, type TopCluster } from "@/lib/api";
import { fetchStories } from "@/lib/storiesApi";
import AllStories from '@/components/stories/AllStories';
import type { Article, Feed, Tag, ViewMode } from "@/types/rss";
import type { Story } from "@/types/stories";
import { useToast } from "@/hooks/use-toast";
import { http } from "@/lib/http";
import { useRouteField } from "@/hooks/useAppRoute";
import { useSessionTimeZone } from "@/hooks/useSessionTimeZone";
import { ReaderTimeZoneContext } from "@/hooks/useReaderTimeZone";
import { useIsMobile } from "@/hooks/use-mobile";

const listingsPath = "/api/adapter-records/listings";
const ListingView = lazy(() => import("@/components/adapters/ListingView"));
const SettingsWorkspace = lazy(() => import("@/components/settings/SettingsWorkspace"));
const McpAuthorizationDialog = lazy(() => import("@/components/McpAuthorizationDialog"));


const PAGE_SIZE = 50;

const Index = () => {
  const auth = useAuth();
  useAppAppearance(auth.user?.id);
  // URLs survive sign-in/out, but loaded data must not cross account sessions.
  return <IndexSession key={auth.user?.id ?? "signed-out"} auth={auth} />;
};

const IndexSession = ({ auth }: { auth: ReturnType<typeof useAuth> }) => {
  const { user, loading: authLoading, signOut, refreshUser } = auth;
  const [securityRevision, setSecurityRevision] = useState(0);
  const verificationRestored = useCallback(() => setSecurityRevision((value) => value + 1), []);
  // Start the normal read requests alongside verification, not after it. Their
  // API handlers still enforce MFA, and the gate keeps every rendered account
  // view (including cached UI state) hidden until the server accepts the session.
  const gateContent = (children: ReactNode) => <AccountSecurityGate
    userId={user?.id} emailVerified={user?.emailVerified} signOut={signOut} onVerificationRestored={verificationRestored}
  >{children}</AccountSecurityGate>;
  const { toast } = useToast();
  const [approved, setApproved] = useState<boolean | null>(null);
  const [approvalMailDisabled, setApprovalMailDisabled] = useState(false);
  // BYOK onboarding (accounts after 2026-07-23 never use shared keys)
  const [byokPrompt, setByokPrompt] = useState(false);
  const [mcpAuthorizationRequest] = useState(() => {
    if (typeof window === "undefined") return "";
    return new URLSearchParams(window.location.search).get("mcp_authorize") || "";
  });

  const [feeds, setFeeds] = useState<Feed[]>([]);
  const [articles, setArticles] = useState<Article[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [stories, setStories] = useState<Story[]>([]);
  const [selectedFeedId, setSelectedFeedId] = useRouteField("feed");
  const [listings, setListings] = useRouteField("listings", true);
  const [selectedArticleId, setSelectedArticleId] = useRouteField("article");
  const [selectedTagIds, setSelectedTagIds] = useRouteField("tags");
  const [selectedStoryId, setSelectedStoryId] = useRouteField("story");
  const [selectedCategory, setSelectedCategory] = useRouteField("category");
  const [selectedNoteFolder, setSelectedNoteFolder] = useRouteField("folder");
  const [viewMode, setViewMode] = useRouteField("view");
  const [searchQuery, setSearchQuery] = useRouteField("q", true);
  // URL/deep-link queries are explicit; only edits in this input are automatic.
  const [automaticSearchQuery, setAutomaticSearchQuery] = useState<string | null>(null);
  const [panel, setPanel] = useRouteField("panel");
  const settingsActive = isSettingsPanel(panel);
  const [, setSettingsSub] = useRouteField("sub", true);
  const [, replacePanel] = useRouteField("panel", true);
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (approved && !panel && query.has("code") && query.has("state") && sessionStorage.getItem("x_oauth_pkce")) {
      replacePanel("connections");
      setSettingsSub("x");
    }
  }, [approved, panel, replacePanel, setSettingsSub]);
  const [messageId, setMessageId] = useRouteField("message");
  const [fileId, setFileId] = useRouteField("file");
  const [, setFileQuery] = useRouteField("fileQuery");
  const [, setFileOffset] = useRouteField("fileOffset");
  const [, setFileRevision] = useRouteField("fileRevision");
  const [, setArticleTab] = useRouteField("articleTab");
  const isMobile = useIsMobile();
  const [articleLinkError, setArticleLinkError] = useState(false);
  // Tag-filter chip row visibility: collapsed by default (header icon toggles);
  // auto-shown while filters are active so filtering is never invisible.
  const [filtersOpen, setFiltersOpen] = useState(false);
  // "Top stories" relevance sort for the clean All Articles view (LLM story
  // clusters, importance-first). Chronological is the DEFAULT; the last-used
  // mode is remembered per device. Cached clusters paint instantly while the
  // fresh set loads (stale-while-revalidate).
  const [topStoriesOn, setTopStoriesOn] = useState(() => {
    try { return localStorage.getItem("gb-top-mode") === "1"; } catch { return false; }
  });
  const readerTimeZone = useSessionTimeZone(user?.id, securityRevision);
  const [topStoriesEnabled, setTopStoriesEnabled] = useState(false);
  const [topClusters, setTopClusters] = useState<TopCluster[]>(() => {
    try { return JSON.parse(localStorage.getItem("gb-top-clusters") || "[]"); } catch { return []; }
  });
  const [loadingTop, setLoadingTop] = useState(false);
  const [topClustersError, setTopClustersError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [syncingFeedId, setSyncingFeedId] = useState<string | null>(null);
  const [crawlerRefreshKey, setCrawlerRefreshKey] = useState(0);
  const [storyRefreshKey, setStoryRefreshKey] = useState(0);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [feedSyncedAt, setFeedSyncedAt] = useState<Record<string, string>>({});
  const [storySyncedAt, setStorySyncedAt] = useState<Record<string, string>>({});
  const [loadingArticles, setLoadingArticles] = useState(false);
  const [articleLoadError, setArticleLoadError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [completeArticleFeed, setCompleteArticleFeed] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const { results: searchResults, setResults: setSearchResults, searching,
    previewsPending, error: searchError, previewError, retry: retrySearch, awaitingSubmit, requestPreviews, previewVersion } =
    useArticleSearch(searchQuery, securityRevision, !!user?.emailVerified && approved === true, automaticSearchQuery === searchQuery);
  const submitSearch = useCallback(() => { setAutomaticSearchQuery(null); retrySearch(); }, [retrySearch]);
  const { navOrder, navHidden, saveNavigation } = useNavigationPreferences(user?.id, securityRevision);
  // Reader-only data must never become a feed row or count toward pagination.
  // A permalink/top-story can belong outside the loaded page or its filters.
  const [openedArticle, setOpenedArticle] = useState<Article | null>(null);
  // Monotonic id per loadArticles call — stale responses (fast feed switching) check it and bail
  const articlesReqSeqRef = useRef(0);
  const previousViewRef = useRef<{ mode: ViewMode; scrollTop: number } | null>(null);

  useEscapeKey(() => setSidebarOpen(false), sidebarOpen);

  useEffect(() => {
    if (!user) return;
    let active = true;
    const apply = (enabled: boolean) => {
      if (!active) return;
      setTopStoriesEnabled(enabled);
      if (!enabled) setTopStoriesOn(false);
    };
    http.get<{ preferences?: { top_stories_enabled?: boolean } }>("/api/auth/profile")
      .then((profile) => apply(profile.preferences?.top_stories_enabled === true))
      .catch(() => apply(false));
    const onChanged = (event: Event) => {
      const enabled = (event as CustomEvent<{ enabled?: boolean }>).detail?.enabled === true;
      apply(enabled);
    };
    window.addEventListener("goodbrief:top-stories-enabled", onChanged);
    return () => {
      active = false;
      window.removeEventListener("goodbrief:top-stories-enabled", onChanged);
    };
  }, [user, securityRevision]);

  /** Fetch a single article by ID (with tags) — used by deep links and What's New. */
  const fetchArticleById = async (articleId: string): Promise<Article | null> => {
    try {
      // Enriched row: flat feed_title/feed_icon/feed_type + tag_ids[] — no
      // separate article_tags query needed.
      const raw = await http.get<ArticleRow>(`/api/articles/${encodeURIComponent(articleId)}`);
      return {
        id: raw.id, feedId: raw.feed_id, feedTitle: raw.feed_title ?? "",
        title: raw.title, excerpt: raw.excerpt ?? "", content: raw.content ?? "",
        url: raw.url, publishedAt: raw.published_at, isRead: raw.is_read,
        isStarred: raw.is_starred, tags: raw.tag_ids || [],
        imageUrl: raw.image_url ?? undefined, aiSummary: raw.ai_summary ?? undefined,
        contentSource: raw.content_source ?? "feed", noteFolder: raw.note_folder ?? null,
        feedType: (raw.feed_type || "rss") as Article["feedType"],
        contentLoaded: true,
      };
    } catch {
      // 404 / fetch failure — same null fallback the old maybeSingle() path had
      return null;
    }
  };

  const loadData = useCallback(async () => {
    if (!user) return;
    try {
      const [f, t, s] = await Promise.all([fetchFeeds(), fetchTags(), fetchStories()]);
      setFeeds(f);
      setTags(t);
      setStories(s);
      // On initial load, use the last :00 boundary as best-guess for when the cron last ran
      setLastSyncedAt((previous) => {
        if (previous) return previous;
        const now = new Date();
        now.setMinutes(0, 0, 0);
        return now.toISOString();
      });
    } catch (err: unknown) {
      console.error("Failed to load data", err);
    }
  }, [user, securityRevision]);

  const loadArticles = useCallback(async (append = false, currentArticles?: Article[]) => {
    if (!user) return;
    if ((viewMode === "story" && selectedStoryId) || viewMode === "whatsnew") { ++articlesReqSeqRef.current; return; }
    // Supersession guard: rapid feed/category switching fires overlapping
    // fetches, and a slow older response must not overwrite a newer one.
    const seq = ++articlesReqSeqRef.current;
    setArticleLoadError(null);
    if (append) setLoadingMore(true);
    else setLoadingArticles(true);
    try {
      const existing = currentArticles ?? articles;
      const offset = append ? existing.length : 0;
      const opts: Parameters<typeof fetchArticles>[0] = { offset, limit: PAGE_SIZE };
      if (viewMode === "story") {
        opts.feedType = "story";
      } else if (selectedFeedId) {
        opts.feedId = selectedFeedId;
        if (selectedNoteFolder) opts.noteFolder = selectedNoteFolder;
      } else if (selectedCategory) {
        // Type tabs and user categories filter server-side (feeds JOIN) —
        // no feeds-list dependency before the first fetch.
        if (selectedCategory === "__type:x") opts.feedType = "x";
        else if (selectedCategory === "__type:rss") opts.feedType = "rss";
        else if (selectedCategory === "__type:newsletter") opts.feedType = "newsletter";
        else if (selectedCategory === "__type:youtube") opts.feedType = "youtube";
        else if (selectedCategory === "__type:podcast") opts.feedType = "podcast";
        else if (selectedCategory === "__type:agent_news") opts.feedType = "agent_news";
        else if (selectedCategory === "__type:publication") opts.feedType = "publication";
        else opts.category = selectedCategory;
      } else {
        // Global "all articles" — feeds.exclude_from_all filtered server-side
        opts.excludeHidden = true;
      }
      if (viewMode === "unread") opts.unreadOnly = true;
      if (viewMode === "starred") opts.starredOnly = true;
      if (selectedTagIds.length > 0) opts.tagIds = selectedTagIds; // filter composes with any view
      const a = await fetchArticles(opts);
      if (seq !== articlesReqSeqRef.current) return; // superseded — a newer request owns the list now
      if (append) {
        setArticles((prev) => [...prev, ...a]);
      } else {
        setArticles(a);
      }
      setHasMore(a.length >= PAGE_SIZE);
      setCompleteArticleFeed(a.length < PAGE_SIZE && viewMode === "all" && !selectedTagIds.length && !selectedNoteFolder
        ? selectedFeedId : null);
    } catch (err: unknown) {
      if (seq === articlesReqSeqRef.current) setArticleLoadError(errorMessage(err) || "Could not load articles. Please retry.");
      console.error("Failed to load articles", err);
    } finally {
      if (seq === articlesReqSeqRef.current) {
        setLoadingArticles(false);
        setLoadingMore(false);
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, selectedFeedId, selectedNoteFolder, selectedCategory, viewMode, selectedStoryId, selectedTagIds, securityRevision]);

  useEffect(() => { loadData(); }, [loadData]);
  useEffect(() => { loadArticles(false); }, [loadArticles]);

  // Approval gate (client-side UX gate; not server-enforced). ONLY a
  // definitive 200 response decides it. Transient failures — a network blip,
  // an aborted fetch on a fast reload, or a 429 from the edge rate-limiter
  // when a reload fires a burst of requests — must NOT flip an already-
  // approved user into PendingApproval. We retry with backoff, and cache a
  // confirmed "approved" verdict so reloads are instant and resilient.
  useEffect(() => {
    if (!user) { setApproved(null); return; }
    if (!user.emailVerified) return;

    const cacheKey = `gb_approved_${user.id}`;
    // Optimistic: if approval was confirmed before, show the app immediately
    // and re-verify in the background (no spinner, no false-pending flash).
    if (localStorage.getItem(cacheKey) === "1") setApproved(true);

    let cancelled = false;
    (async () => {
      const { getIdToken } = await import("@/lib/firebase-auth");
      const apiUrl = import.meta.env.VITE_API_URL || "";
      for (let attempt = 0; attempt < 5 && !cancelled; attempt++) {
        try {
          const token = await getIdToken();
          if (token) {
            const res = await fetch(`${apiUrl}/api/auth/approval-status`, {
              headers: { Authorization: `Bearer ${token}` },
            });
            if (res.ok) {
              const data = await res.json();
              if (cancelled) return;
              const ok = !!data.approved;
              setApproved(ok);
              setApprovalMailDisabled(data.approval_mail_disabled === true);
              const hasAiKey = data.has_ai_key ?? data.has_gemini_key;
              if (ok && data.byok && !hasAiKey && !sessionStorage.getItem("gb-byok-later")) {
                setByokPrompt(true);
              }
              if (ok) localStorage.setItem(cacheKey, "1");
              else localStorage.removeItem(cacheKey);
              return;
            }
            // non-2xx (429 rate-limit / 5xx / 401): transient — retry below.
          }
        } catch { /* network error — transient, retry below */ }
        await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
      }
      // Retries exhausted with no definitive answer: leave `approved` as-is
      // (cached value, or null → keep the loading spinner) rather than
      // showing a false PendingApproval. A genuinely-pending user has no
      // cache and resolves once a poll succeeds — PendingApproval polls too.
    })();
    return () => { cancelled = true; };
  }, [user]);

  // Resolve ANY URL-selected article, not just the first list page. Cancellation
  // prevents slow responses from resurrecting an article after Back/sign-out.
  useEffect(() => {
    setArticleLinkError(false);
    if (!user || !approved || !selectedArticleId) {
      setOpenedArticle(null);
      return;
    }
    let cancelled = false;
    const existing = (searchResults ?? articles).find(a => a.id === selectedArticleId)
      ?? (openedArticle?.id === selectedArticleId ? openedArticle : undefined);
    if (existing?.contentLoaded !== false && existing) {
      setOpenedArticle(existing);
      return;
    }
    fetchArticleById(selectedArticleId).then(mapped => {
      if (cancelled) return;
      if (!mapped) { setArticleLinkError(true); return; }
      setOpenedArticle(mapped);
      // Hydrate only rows already returned by the feed/search endpoints.
      setArticles(prev => prev.map(a => a.id === mapped.id ? { ...a, ...mapped } : a));
      setSearchResults(prev => prev?.map(a => a.id === mapped.id
        ? { ...a, ...mapped, searchMatches: a.searchMatches, chatMatch: a.chatMatch } : a) ?? null);
    });
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, approved, selectedArticleId, securityRevision]);

  const handleSync = useCallback(async () => {
    // Story view: enrich the current story
    if (viewMode === "story" && selectedStoryId) {
      const story = stories.find(s => s.id === selectedStoryId);
      if (!story) return;
      setSyncingFeedId(`story:${selectedStoryId}`);
      try {
        const data = await http.post<EnrichmentResponse>("/api/stories/auto-enrich", { storyId: story.id });
        const result = data?.results?.[0];
        // Immediately refetch stories to get accurate last_enriched_at.
        // Best-effort: a failed refetch must not turn a successful enrichment
        // into the "Enrichment failed" toast (the old shim never threw here).
        if(result?.status==='queued') {toast({title:"Research queued",description:"Follow progress in the story's Activity tab."});setStoryRefreshKey(k=>k+1);return;}
        const freshStory = await fetchStories()
          .then(list => list.find(s => s.id === selectedStoryId))
          .catch(() => undefined);
        const now = new Date().toISOString();
        const enrichedAt = freshStory?.lastEnrichedAt || now;
        if (freshStory) {
          setStories(prev => prev.map(s => s.id === selectedStoryId ? {
            ...s,
            lastEnrichedAt: enrichedAt,
            summaryUpdatedAt: freshStory.summaryUpdatedAt,
            summary: freshStory.summary || s.summary,
          } : s));
        }
        setStorySyncedAt(prev => ({ ...prev, [selectedStoryId]: enrichedAt }));
        setStoryRefreshKey(k => k + 1); // force StoryTimeline/MetricStoryView to reload
        if (!result || result?.status === "error" || result?.status === "incomplete" || (!result?.added && !result?.updated && result?.reason && !["no new data", "period already captured"].includes(result.reason) && result?.status !== "unchanged")) {
          toast({ title: result?.added ? "Partially updated" : "Could not complete the check", description: result?.reason || "Please try again.", variant: "destructive" });
        } else if (result?.added > 0 || result?.updated > 0) {
          const isData = story.storyType === "data";
          toast({ title: isData ? "Metric updated" : `Enriched! Added ${result.added} new article${result.added > 1 ? "s" : ""}`, description: isData ? result.reason : undefined });
        } else {
          toast({ title: "Checked — no new observation", description: result?.reason || "Nothing significant since last enrichment" });
        }
        await loadData();
      } catch {
        toast({ title: "Enrichment failed", variant: "destructive" });
      } finally {
        setSyncingFeedId(null);
      }
      return;
    }

    // Refresh the published feed/activity only; do not run every source or paid research.
    if (viewMode === "story") {
      await loadArticles(false);
      setStoryRefreshKey(k => k + 1);
      return;
    }

    if (feeds.length === 0) {
      toast({ title: "No feeds", description: "Import some feeds first!" });
      return;
    }
    const activeFeed = selectedFeedId ? feeds.find((f) => f.id === selectedFeedId) : null;
    setSyncingFeedId(activeFeed?.id ?? "all");
    try {
      if (activeFeed) {
        await syncSingleFeed(activeFeed);
        toast({ title: "Synced!", description: `${activeFeed.title} has been refreshed.` });
      } else {
        await syncAllFeeds(feeds.map((f) => f.id), feeds);
        toast({ title: "Synced!", description: "Your feeds have been refreshed." });
        // Recompute top-stories clusters now that every source type is done
        // (server no-ops unless the feature is enabled). Not awaited — the
        // LLM pass takes seconds; the view refreshes when it lands.
        triggerTopStoriesCluster()
          .then(() => {
            setTopClustersError(null);
            return fetchTopStories();
          })
          .then(setTopClusters)
          .catch((err: unknown) => {
            const message = errorMessage(err) || "Top-stories ranking failed";
            setTopClustersError(message);
            toast({ title: "Ranking failed", description: message, variant: "destructive" });
          });
      }
      await loadArticles(false);
      if (activeFeed?.feedType === "crawler") setCrawlerRefreshKey(k => k + 1);
      // Stamp exact time sync completed
      const now = new Date().toISOString();
      if (activeFeed) {
        setFeedSyncedAt(prev => ({ ...prev, [activeFeed.id]: now }));
      } else {
        setLastSyncedAt(now);
      }
    } catch {
      toast({ title: "Sync failed", description: "Couldn't fetch the feed.", variant: "destructive" });
    } finally {
      setSyncingFeedId(null);
    }
  }, [feeds, selectedFeedId, loadArticles, toast, viewMode, selectedStoryId, stories, loadData]);

  const { scrollRef, pulling, pullDistance, refreshing, touchHandlers } = usePullToRefresh(handleSync);

  const handleSelectArticle = async (id: string, chatMessageId?: string | null, attachmentId?: string) => {
    // Match buttons choose the destination explicitly; opening a title/full-text
    // hit must not jump to chat just because the article also has a chat hit.
    if (chatMessageId !== undefined) {
      setSearchResults(prev => prev?.map(a => {
        if (a.id !== id) return a;
        const match = a.searchMatches?.find(m => m.kind === "chat" && m.messageId === chatMessageId);
        return {...a, attachmentMatchId: attachmentId, chatMatch: match ? {
          messageId: match.messageId!, role: match.role!,
          snippet: match.parts.map(p => p.text).join(""),
        } : undefined};
      }) ?? null);
    }
    setSelectedArticleId(id);
    setMessageId(chatMessageId ?? null);
    setFileId(attachmentId ?? null);
    setFileQuery(attachmentId?searchQuery:"");
    setFileOffset("");
    setFileRevision("");
    if (attachmentId) setArticleTab("files");
    else if (chatMessageId) setArticleTab("ai");
    const allArts = searchResults ?? articles;
    const article = allArts.find((a) => a.id === id);
    // The URL-selection effect loads light rows and deep links alike.
    if (article && !article.isRead) {
      await updateArticle(id, { is_read: true });
      setOpenedArticle(prev => prev?.id === id ? { ...prev, isRead: true } : prev);
      setArticles((prev) => prev.map((a) => (a.id === id ? { ...a, isRead: true } : a)));
      if (searchResults) {
        setSearchResults((prev) => prev?.map((a) => (a.id === id ? { ...a, isRead: true } : a)) ?? null);
      }
    }
  };

  const cleanAllView = viewMode === "all" && !selectedFeedId && !selectedCategory && !searchQuery;
  const topModeActive = topStoriesEnabled && topStoriesOn;

  useEffect(() => {
    try { localStorage.setItem("gb-top-mode", topStoriesOn ? "1" : "0"); } catch { /* private mode */ }
  }, [topStoriesOn]);

  useEffect(() => {
    if (!topModeActive || !cleanAllView) return;
    const load = () => {
      setLoadingTop(true);
      setTopClustersError(null);
      fetchTopStories()
        .then((cls) => {
          setTopClusters(cls);
          try { localStorage.setItem("gb-top-clusters", JSON.stringify(cls)); } catch { /* quota */ }
        })
        .catch((err: unknown) => setTopClustersError(errorMessage(err) || "Could not load ranked stories."))
        .finally(() => setLoadingTop(false));
    };
    load();
    // The hourly cron recomputes clusters server-side, but a PWA resumed from
    // background never remounts — refetch on visibility so the ranking isn't
    // frozen at whenever the app was last opened.
    const onVis = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [topModeActive, cleanAllView, securityRevision]);

  /** Clusters load independently. Open their article without adding a feed row. */
  const openTopStoryArticle = (art: Article) => {
    setOpenedArticle({ ...art, isRead: true });
    setSelectedArticleId(art.id);
    if (!art.isRead) {
      updateArticle(art.id, { is_read: true });
      const markRead = (a: Article) => (a.id === art.id ? { ...a, isRead: true } : a);
      setArticles((prev) => prev.map(markRead));
      setTopClusters((prev) => prev.map((cl) => ({ ...cl, articles: cl.articles.map(markRead) })));
    }
  };

  const handleToggleStar = async (id: string) => {
    const allArts = searchResults ?? articles;
    const article = openedArticle?.id === id ? openedArticle : allArts.find((a) => a.id === id);
    if (!article) return;
    const newVal = !article.isStarred;
    setOpenedArticle(prev => prev?.id === id ? { ...prev, isStarred: newVal } : prev);
    setArticles((prev) => prev.map((a) => (a.id === id ? { ...a, isStarred: newVal } : a)));
    if (searchResults) {
      setSearchResults((prev) => prev?.map((a) => (a.id === id ? { ...a, isStarred: newVal } : a)) ?? null);
    }
    await updateArticle(id, { is_starred: newVal });
  };

  const handleSelectStory = (id: string) => {
    setSelectedStoryId(id);
    setSearchQuery("");
    setViewMode("story");
    setSelectedFeedId(null);
    setSelectedTagIds([]);
    setSelectedArticleId(null);
  };

  const handleLoadMore = useCallback(() => {
    if (loadingMore || !hasMore) return;
    loadArticles(true, articles);
  }, [loadingMore, hasMore, loadArticles, articles]);

  const displayedArticles = searchResults ?? articles;

  const selectedArticle = (openedArticle?.id === selectedArticleId ? openedArticle : undefined)
    ?? displayedArticles.find((a) => a.id === selectedArticleId)
    ?? articles.find((a) => a.id === selectedArticleId);
  const readerArticle = useMemo(() => selectedArticle ? {
    ...selectedArticle, attachmentMatchId: fileId ?? undefined,
    chatMatch: messageId ? { messageId, role: "user" as const, snippet: "" } : undefined,
  } : undefined, [selectedArticle, messageId, fileId]);
  const resetReaderScroll = useCallback((element: HTMLDivElement | null) => {
    if (element) element.scrollTop = 0;
  }, []);
  const currentFeed = feeds.find((f) => f.id === selectedFeedId);
  const listingFeed = listings === "1" && !settingsActive && !selectedArticleId && !searchQuery && viewMode === "all" ? selectedFeedId : null;
  const paneHeading = useCallback((heading: HTMLHeadingElement | null) => {
    // Browsers can match :focus-visible during a direct route load.
    const options: FocusOptions & { focusVisible: boolean } = { focusVisible: false };
    if (listingFeed) heading?.focus(options);
  }, [listingFeed]);
  const currentTags = tags.filter((t) => selectedTagIds.includes(t.id));
  const currentStory = stories.find((s) => s.id === selectedStoryId);

  const handleNextArticle = useCallback(() => {
    if (!selectedArticleId) return;
    const idx = displayedArticles.findIndex(a => a.id === selectedArticleId);
    if (idx >= 0 && idx < displayedArticles.length - 1) {
      handleSelectArticle(displayedArticles[idx + 1].id);
    }
  }, [selectedArticleId, displayedArticles]);

  const pageTitle =
    viewMode === "whatsnew"
      ? "What's New"
      : viewMode === "story" && currentStory
      ? `${currentStory.icon} ${currentStory.name}`
      : viewMode === "story" ? "All Stories"
      : selectedCategory === "__type:x"
      ? "All X Posts"
      : selectedCategory === "__type:rss"
      ? "All Feeds"
      : selectedCategory === "__type:newsletter"
      ? "All Newsletters"
      : selectedCategory === "__type:youtube"
      ? "All YouTube"
      : selectedCategory === "__type:podcast"
      ? "All Podcasts"
      : selectedCategory === "__type:agent_news"
      ? "All Agent News"
      : selectedCategory === "__type:publication"
      ? "All Publications"
      : selectedCategory
      ? selectedCategory
      : selectedFeedId && currentFeed
      ? currentFeed.title
      : viewMode === "unread" ? "Unread"
      : viewMode === "starred" ? "Starred"
      : topModeActive && cleanAllView ? "Top Stories · Last 24h"
      : "All Articles";

  if (authLoading) {
    return gateContent(
      <div className="flex min-h-[100dvh] items-center justify-center bg-background">
        <RefreshCw className="w-5 h-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!user) return gateContent(<AuthPage />);

  if (user.emailVerified === false) {
    return gateContent(
      <EmailVerification
        onSignOut={signOut}
        onRefresh={refreshUser}
      />
    );
  }

  if (approved === null) {
    return gateContent(
      <div className="flex min-h-[100dvh] items-center justify-center bg-background">
        <RefreshCw className="w-5 h-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (approved === false) return gateContent(<PendingApproval mailDisabled={approvalMailDisabled} onMailDisabled={setApprovalMailDisabled} onSignOut={signOut} onApproved={() => { if (user) localStorage.setItem(`gb_approved_${user.id}`, "1"); setApproved(true); }} />);

  // Tags are a FILTER on whatever article list is showing (All/Unread/Starred,
  // a feed, a category) — not a separate view. Toggled from the chip row in
  // ArticleList. If the current context can't show a filtered list (custom feed
  // dashboard, individual story/What's-New views), jump to All Articles so the filter is
  // visibly applied instead of silently doing nothing (the old dead-click bug).
  const handleToggleTag = (id: string) => {
    setSelectedTagIds((prev) => (prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]));
    const activeFeed = selectedFeedId ? feeds.find((f) => f.id === selectedFeedId) : null;
    if (newsletterFor(activeFeed?.feedSubtype)) setSelectedFeedId(null);
    if ((viewMode === "story" && selectedStoryId) || viewMode === "whatsnew" || viewMode === "tag") setViewMode("all");
    setSelectedArticleId(null);
    setSelectedStoryId(null);
  };

  const articleFeed = (
    articleLoadError ? <div role="alert" className="p-6 text-sm text-muted-foreground">
      <p>{articleLoadError}</p>
      <button className="mt-3 text-primary underline" onClick={() => loadArticles(false)}>Retry loading articles</button>
    </div> : <ArticleList
      selectedTagIds={selectedTagIds}
      onToggleTag={handleToggleTag}
      showTagFilters={filtersOpen}
      articles={displayedArticles}
      emptyState={viewMode === "story" ? { title: selectedTagIds.length ? "No matching story updates" : "No published updates yet", description: "Published story reports appear here. Quiet checks and failures are recorded in Activity." } : undefined}
      tags={tags}
      loading={loadingArticles || searching}
      selectedArticleId={selectedArticleId}
      onSelectArticle={handleSelectArticle}
      onToggleStar={handleToggleStar}
      onViewBriefing={() => { setViewMode("whatsnew"); setSelectedFeedId(null); setSelectedTagIds([]); setSelectedStoryId(null); setSelectedCategory(null); }}
      hasMore={!searchResults && hasMore}
      onLoadMore={handleLoadMore}
      loadingMore={loadingMore}
      currentFeed={viewMode === "story" ? undefined : currentFeed}
      onArticlesChanged={() => loadArticles(false)}
      crawlerRefreshKey={crawlerRefreshKey}
    />
  );

  const listingEntryFeed = !settingsActive && !searchQuery && !selectedArticleId && viewMode === "all" &&
    (currentFeed?.feedType === "crawler" || (currentFeed?.feedType === "newsletter" &&
      (isClassifiedsFeed(currentFeed) || !newsletterFor(currentFeed.feedSubtype))))
    ? currentFeed.id : undefined;
  const inlineMobileNavigation = isMobile && !panel && !!listingFeed;
  const sidebarProps = {
    feeds, tags, articles, stories, viewMode, selectedFeedId, selectedStoryId, selectedCategory,
    selectedNoteFolder,
    onSetViewMode: (m: ViewMode) => { if (m === viewMode && !selectedStoryId && !selectedCategory && !searchQuery && (m === "story" || !selectedArticleId)) { setSelectedArticleId(null); void loadArticles(false); return; } if (m === "story") setSelectedFeedId(null); setSearchQuery(""); setViewMode(m); setSelectedArticleId(null); setSelectedStoryId(null); setSelectedCategory(null); if (m !== "whatsnew") { setArticles([]); setLoadingArticles(true); } },
    // Re-clicking the CURRENT selection changes no state, so the loadArticles
    // effect never re-fires — and the optimistic spinner set below would hang
    // forever over an empty list (long-standing bug). When nothing will change,
    // refetch explicitly: a re-click acts as a refresh. (Duplicate fetches from
    // the effect + direct call are harmless — the request seq guard keeps one.)
    onSelectFeed: (id: string | null) => {
      setSearchQuery("");
      const noStateChange = selectedFeedId === id && !selectedCategory && !selectedNoteFolder && (!id || viewMode === "all");
      setSelectedFeedId(id); setSelectedCategory(null); setSelectedNoteFolder(null); if (id) setViewMode("all"); setSelectedArticleId(null); setSelectedStoryId(null); setArticles([]); setLoadingArticles(true);
      if (feeds.some(feed => feed.id === id && isClassifiedsFeed(feed))) setListings("1");
      if (noStateChange) loadArticles(false);
    },
    onSelectStory: handleSelectStory,
    onSelectCategory: (cat: string) => {
      setSearchQuery("");
      const noStateChange = selectedCategory === cat && !selectedFeedId && selectedTagIds.length === 0 && viewMode === "all";
      setSelectedCategory(cat); setSelectedFeedId(null); setSelectedTagIds([]); setSelectedStoryId(null); setViewMode("all"); setSelectedArticleId(null); setArticles([]); setLoadingArticles(true);
      if (noStateChange) loadArticles(false);
    },
    onSelectNoteFolder: (folder: string | null) => { setSelectedNoteFolder(folder); setSelectedArticleId(null); },
    onFeedsChanged: loadData,
    onStoriesChanged: loadData,
    onArticlesChanged: () => loadArticles(false),
    searchQuery,
    onSearchQueryChange: (q: string) => {
      setAutomaticSearchQuery(q);
      setSearchQuery(q);
      // The results view lives in the main list container, which is hidden
      // while an article is open — close the article so typing a search
      // always surfaces the results instead of doing nothing visible.
      if (q.trim()) { setSelectedArticleId(null); setPanel(null); }
    },
    onSearchSubmit: submitSearch,
    searching,
    navigationOrder: navOrder, navigationHidden: navHidden,
  };

  return gateContent(
    <ReaderTimeZoneContext.Provider value={readerTimeZone}>
    <div className={`flex bg-background ${listingFeed ? "min-h-[100dvh]" : "h-[100dvh] overflow-hidden"}`}>
      {/* Desktop sidebar */}
      {!isMobile && <div className="sticky top-0 h-[100dvh] hidden md:flex w-64 border-r border-border flex-shrink-0 overflow-hidden">
        <FeedSidebar {...sidebarProps} />
      </div>}

      {/* Mobile sidebar */}
      <AnimatePresence>
        {isMobile && !inlineMobileNavigation && (sidebarOpen || (panel && !settingsActive)) && (
          <>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-40 bg-foreground/30 backdrop-blur-sm md:hidden" onClick={() => setSidebarOpen(false)} />
            <motion.div initial={{ x: "-100%" }} animate={{ x: 0 }} exit={{ x: "-100%" }} transition={{ type: "spring", damping: 25, stiffness: 300 }} className="fixed inset-y-0 left-0 z-50 w-72 md:hidden">
              <FeedSidebar {...sidebarProps} onClose={() => setSidebarOpen(false)} />
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {byokPrompt && <ByokOnboarding onDone={() => setByokPrompt(false)} />}
      {mcpAuthorizationRequest && (
        <Suspense fallback={null}>
          <McpAuthorizationDialog requestId={mcpAuthorizationRequest} />
        </Suspense>
      )}
      <BoundListingRoute feedId={listings ? undefined : listingEntryFeed} open={setListings} />
      {/* Main */}
      <main className="flex-1 flex flex-col min-w-0 overflow-x-clip">
        <header className="gb-main-header flex items-center gap-3 px-4 pb-3 pt-[calc(0.75rem_+_env(safe-area-inset-top,0px))] border-b border-border bg-background/95 backdrop-blur-sm flex-shrink-0">
          <button onClick={() => setSidebarOpen(open => !open)} aria-expanded={sidebarOpen}
            aria-label={sidebarOpen ? "Close navigation" : "Open navigation"} className="md:hidden p-1.5 rounded-lg hover:bg-secondary transition-colors">
            <Menu className="w-5 h-5" />
          </button>
          <h2 ref={paneHeading} tabIndex={-1} className="font-serif text-lg font-semibold flex-1 truncate outline-none ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">{settingsActive ? "Settings" : searchQuery ? `Results for "${searchQuery}"` : listingFeed ? currentFeed?.title ?? "Listings" : pageTitle}</h2>
          <div className="gb-main-header-actions flex items-center gap-2">
            <button
              aria-label="Copy link to this page"
              title="Copy link to this page"
              className="p-1.5 rounded-lg hover:bg-secondary transition-colors"
              onClick={async () => {
                try {
                  const url = new URL(window.location.href);
                  // One-time authorization/action parameters are not page links.
                  url.searchParams.delete("mcp_authorize");
                  url.searchParams.delete("action");
                  await navigator.clipboard.writeText(url.toString());
                  toast({ title: "Page link copied", description: "Requires sign-in to an account with access." });
                } catch { toast({ title: "Could not copy link", description: "Copy it from the address bar instead.", variant: "destructive" }); }
              }}
            ><LinkIcon className="w-4 h-4 text-muted-foreground" /></button>
            {topStoriesEnabled && cleanAllView && !settingsActive && !selectedArticle && (
              <button
                onClick={() => setTopStoriesOn((v) => !v)}
                className={`p-1.5 rounded-lg hover:bg-secondary transition-colors ${topStoriesOn ? "text-primary" : "text-muted-foreground"}`}
                title={topStoriesOn ? "Back to chronological" : "Top stories (last 24h, ranked)"}
              >
                <TrendingUp className="w-4 h-4" />
              </button>
            )}
            {(() => {
              // Tag-filter toggle — only where the chips can actually apply
              const activeFeed = selectedFeedId ? feeds.find((f) => f.id === selectedFeedId) : null;
              const filtersApply =
                !listingFeed && !settingsActive && tags.length > 0 && !searchQuery && !selectedArticle &&
                !(viewMode === "story" && selectedStoryId) && viewMode !== "whatsnew" &&
                !newsletterFor(activeFeed?.feedSubtype) &&
                // Top-stories mode renders clusters, not the filterable list
                !(topModeActive && cleanAllView);
              if (!filtersApply) return null;
              const active = selectedTagIds.length > 0;
              return (
                <button
                  onClick={() => setFiltersOpen((v) => !v)}
                  className={`relative p-1.5 rounded-lg hover:bg-secondary transition-colors ${filtersOpen || active ? "text-primary" : "text-muted-foreground"}`}
                  title="Tag filters"
                >
                  <TagIcon className="w-4 h-4" />
                  {active && (
                    <span className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-0.5 rounded-full bg-primary text-primary-foreground text-[9px] font-bold flex items-center justify-center">
                      {selectedTagIds.length}
                    </span>
                  )}
                </button>
              );
            })()}
            {(() => {
              const activeFeed = selectedFeedId ? feeds.find((f) => f.id === selectedFeedId) : null;
              const noSyncFeed =
                settingsActive ||
                activeFeed?.feedType === "notes" ||
                activeFeed?.feedType === "newsletter" ||
                activeFeed?.url?.startsWith("bookmarks://") ||
                !!searchQuery;
              if (noSyncFeed) return null;
              const scopeKey = viewMode === "story" && selectedStoryId
                ? `story:${selectedStoryId}`
                : activeFeed?.id ?? "all";
              const isSyncing = syncingFeedId === scopeKey;
              return (
                <button
                  onClick={handleSync}
                  disabled={isSyncing}
                  aria-label={isSyncing ? "Syncing" : "Sync"}
                  className="p-1.5 rounded-lg hover:bg-secondary transition-colors disabled:opacity-50"
                >
                  <RefreshCw className={`w-4 h-4 text-muted-foreground ${isSyncing ? "animate-spin" : ""}`} />
                </button>
              );
            })()}
          </div>
        </header>

        {inlineMobileNavigation && sidebarOpen && <aside aria-label="Feed navigation" className="h-64 shrink-0 border-b border-border">
          <FeedSidebar {...sidebarProps} onClose={() => setSidebarOpen(false)} />
        </aside>}

        {settingsActive && <Suspense fallback={<p role="status" className="p-6 text-sm text-muted-foreground">Loading settings…</p>}><SettingsWorkspace panel={panel} feeds={feeds} tags={tags} stories={stories} onFeedsChanged={loadData} onArticlesChanged={() => loadArticles(false)} navOrder={navOrder} navHidden={navHidden} onNavigationChange={saveNavigation} /></Suspense>}

        {/* Article detail view - rendered on top when active */}
        {selectedArticle && readerArticle && (
          <div key={selectedArticle.id} className={`flex-1 overflow-y-auto ${settingsActive ? "hidden" : ""}`} ref={resetReaderScroll}>
            <ArticleView
              article={readerArticle}
              tags={tags}
              onBack={() => {
                setSelectedArticleId(null);
                const prev = previousViewRef.current;
                if (prev) {
                  setViewMode(prev.mode);
                  previousViewRef.current = null;
                  requestAnimationFrame(() => {
                    requestAnimationFrame(() => {
                      if (scrollRef.current) scrollRef.current.scrollTop = prev.scrollTop;
                    });
                  });
                }
              }}
              onNext={handleNextArticle}
              onToggleStar={() => handleToggleStar(selectedArticle.id)}
              onTagsChanged={async () => {
                if (selectedArticleId) {
                  // GET /api/articles/:id/tags returns a plain array of tag ids.
                  // On failure, leave the current tags untouched (the old shim
                  // path would have cleared them — that was a latent bug).
                  let tagIds: string[];
                  try {
                    tagIds = (await http.get<string[]>(`/api/articles/${selectedArticleId}/tags`)) || [];
                  } catch {
                    return;
                  }
                  const updateTags = (a: Article) => a.id === selectedArticleId ? { ...a, tags: tagIds } : a;
                  setArticles(prev => prev.map(updateTags));
                  if (searchResults) {
                    setSearchResults(prev => prev?.map(updateTags) ?? null);
                  }
                  setOpenedArticle(prev => prev?.id === selectedArticleId ? updateTags(prev) : prev);
                }
              }}
              onTagCreated={loadData}
              notesFeedId={feeds.find(f => f.feedType === "notes")?.id ?? null}
              onArticleUpdated={(id, updates) => {
                setOpenedArticle(prev => prev?.id === id ? { ...prev, ...updates } : prev);
                setArticles(prev => prev.map(a => a.id === id ? { ...a, ...updates } : a));
                if (searchResults) {
                  setSearchResults(prev => prev?.map(a => a.id === id ? { ...a, ...updates } : a) ?? null);
                }
              }}
            />
          </div>
        )}

        {!settingsActive && selectedArticleId && !selectedArticle && (
          <div className="p-8 text-muted-foreground" role="status">
            {articleLinkError ? "This article could not be opened. It may have been deleted, belong to another account, or be temporarily unavailable." : "Loading article…"}
            <button className="ml-3 text-primary underline" onClick={() => setSelectedArticleId(null)}>Back to list</button>
          </div>
        )}

        {/* Main list/content - always mounted, hidden when article is open */}
        <div
          ref={scrollRef}
          {...(listingFeed ? {} : touchHandlers)}
          className={`flex-1 relative ${listingFeed ? "" : "overflow-y-auto"} ${selectedArticleId || settingsActive ? "hidden" : ""}`}
        >
          {/* Pull-to-refresh indicator */}
          {(pulling || refreshing) && (
            <div
              className="flex items-center justify-center transition-all duration-200"
              style={{ height: pullDistance }}
            >
              <RefreshCw className={`w-5 h-5 text-muted-foreground ${refreshing ? "animate-spin" : ""}`} style={{ opacity: Math.min(pullDistance / 80, 1) }} />
            </div>
          )}
          {listingFeed ? (
            <Suspense fallback={<p role="status">Loading listings…</p>}>
                <ListingView key={listingFeed} path={listingsPath + "/feed/" + encodeURIComponent(listingFeed)}
                  emailCount={completeArticleFeed === listingFeed && !loadingArticles && !articleLoadError ? articles.length : undefined}
                  emails={articleFeed} onExit={() => setListings(null)} />
            </Suspense>
          ) : searchQuery.trim() ? (
            <SearchResultsView
              articles={searchResults ?? []} feeds={feeds} tags={tags}
              navOrder={navOrder} navHidden={navHidden}
              selectedArticleId={selectedArticleId} onSelectArticle={handleSelectArticle}
              onToggleStar={handleToggleStar} searching={searching}
              previewsPending={previewsPending} error={searchError}
              previewError={previewError} onRetry={submitSearch} awaitingSubmit={awaitingSubmit}
              onVisibleArticleIds={requestPreviews} previewVersion={previewVersion}
            />
          ) : topModeActive && cleanAllView && searchResults === null ? (
            <TopStoriesView
              clusters={topClusters}
              loading={loadingTop}
              error={topClustersError}
              selectedArticleId={selectedArticleId}
              onSelectArticle={openTopStoryArticle}
            />
          ) : viewMode === "whatsnew" ? (
            <WhatsNew onOpenArticle={(id) => {
              previousViewRef.current = { mode: "whatsnew", scrollTop: scrollRef.current?.scrollTop ?? 0 };
              void handleSelectArticle(id);
            }} />
          ) : viewMode === "story" && !currentStory ? (
            <AllStories refreshKey={storyRefreshKey}>{articleFeed}</AllStories>
          ) : viewMode === "story" && currentStory ? (
            <StoryTimeline
              key={`${currentStory.id}-${storyRefreshKey}`}
              story={currentStory}
              tags={tags}
              onStoryUpdated={loadData}
            />
          ) : (
            articleFeed
          )}
        </div>
      </main>
    </div>
    </ReaderTimeZoneContext.Provider>
  );
};

function BoundListingRoute({ feedId, open }: { feedId?: string; open: (value: "1") => void }) {
  const request = useRef<Promise<{ feedId: string; bindingId: string }[]>>(null);
  useEffect(() => {
    if (!feedId) return;
    let active = true;
    request.current ??= http.get<{ bindings: { feedId: string; bindingId: string }[] }>(listingsPath, { retry: false, timeoutMs: 10000 })
      .then(result => Array.isArray(result?.bindings) ? result.bindings : []).catch(() => []);
    void request.current.then(rows => {
      if (active && rows.some(row => row?.feedId === feedId && row.bindingId)) open("1");
    });
    return () => { active = false; };
  }, [feedId, open]);
  return null;
}

export default Index;
