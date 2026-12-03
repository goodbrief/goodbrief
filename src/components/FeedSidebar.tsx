import { isSettingsPanel } from "@/lib/settingsNavigation";
import AgentNewsManager from "./AgentNewsManager";
import { useState, useEffect, useCallback, useRef, lazy, Suspense } from "react";
import { useRoutePanel, useRouteField } from "@/hooks/useAppRoute";
import { Newspaper, Eye, Star, Tag, Rss, ChevronDown, LogOut, Mail, BookOpen, Plus, Settings, Bookmark, Upload, Sparkles, Bot, Youtube, Headphones, Globe, NotebookPen, FileUp, Folder, FolderOpen, Search, X, LineChart } from "lucide-react";
// Settings are owned by the main workspace; heavy source dialogs load on demand.
import MarketWidget from "./MarketWidget";
import WeatherWidget from "./WeatherWidget";
import AddNewsletter from "./AddNewsletter";
import { newsletters, newsletterFor } from "@/adapters/registry";
import AddFeedDialog from "./AddFeedDialog";
import FeedManager from "./FeedManager";
import BookmarkImporter from "./BookmarkImporter";
import BookmarksManager from "./BookmarksManager";
import CreateStoryDialog from "./CreateStoryDialog";
import StoryManager from "./StoryManager";
import QuickAddUrl from "./QuickAddUrl";
import AddYouTubeChannel from "./AddYouTubeChannel";
import NewsletterManager from "./NewsletterManager";
import YouTubeManager from "./YouTubeManager";
import AddPodcastDialog from "./AddPodcastDialog";
import PodcastManager from "./PodcastManager";
import AddPublicationDialog from "./AddPublicationDialog";
import PublicationManager from "./PublicationManager";
import AddXAccount from "./AddXAccount";
import XManager from "./XManager";
import AddCrawlerDialog from "./AddCrawlerDialog";
import AddPolymarketDialog from "./AddPolymarketDialog";
import PolymarketManager from "./PolymarketManager";
const CrawlerManager = lazy(() => import("./CrawlerManager")); // pulls CrawlerDataView (recharts)
import NoteEditor from "./NoteEditor";
import NotesImporter from "./NotesImporter";
import NotesManager from "./NotesManager";
import { DEFAULT_ORDER } from "./NavCustomizer";
import { getOrCreateNotesFeed, getNoteFolders } from "@/lib/notesApi";
import { useAuth } from "@/hooks/useAuth";
import { fetchUserPreferences, saveUserPreferences, type SidebarSectionState } from "@/lib/preferencesApi";
import type { Feed, Tag as TagType, Article, ViewMode } from "@/types/rss";
import type { Story } from "@/types/stories";

interface FeedSidebarProps {
  feeds: Feed[];
  tags: TagType[];
  articles: Article[];
  stories: Story[];
  viewMode: ViewMode;
  selectedFeedId: string | null;
  selectedStoryId: string | null;
  selectedCategory: string | null;
  selectedNoteFolder: string | null;
  onSetViewMode: (mode: ViewMode) => void;
  onSelectFeed: (id: string | null) => void;
  onSelectStory: (id: string) => void;
  onSelectCategory: (category: string) => void;
  onSelectNoteFolder: (folder: string | null) => void;
  onClose?: () => void;
  onFeedsChanged: () => void;
  onArticlesChanged: () => void;
  onStoriesChanged: () => void;
  // Search
  searchQuery: string;
  onSearchQueryChange: (q: string) => void;
  onSearchSubmit?: () => void;
  searching: boolean;
  navigationOrder?: string[];
  navigationHidden?: string[];
}

export default function FeedSidebar({
  feeds, tags, articles, stories, viewMode, selectedFeedId, selectedStoryId, selectedCategory, selectedNoteFolder,
  onSetViewMode, onSelectFeed, onSelectStory, onSelectCategory, onSelectNoteFolder, onClose, onFeedsChanged, onArticlesChanged,
  searchQuery, onSearchQueryChange, onSearchSubmit, searching, navigationOrder = DEFAULT_ORDER, navigationHidden = [], onStoriesChanged,
}: FeedSidebarProps) {
  const { signOut } = useAuth();
  const [showNewsletter, setShowNewsletter] = useState(false);
  const [addingSubtype, setAddingSubtype] = useState<string | null>(null);
  const AddStructuredFeed = newsletterFor(addingSubtype)?.Add;
  const [showCreateStory, setShowCreateStory] = useState(false);
  const [showAddFeed, setShowAddFeed] = useState(false);
  const [showAddYouTube, setShowAddYouTube] = useState(false);
  const [showFeedManager, setShowFeedManager] = useRoutePanel("feeds");
  const [showNewsletterManager, setShowNewsletterManager] = useRoutePanel("newsletters");
  const [showYouTubeManager, setShowYouTubeManager] = useRoutePanel("youtube");
  const [showAddPodcast, setShowAddPodcast] = useState(false);
  const [showAgentNewsManager, setShowAgentNewsManager] = useRoutePanel("agent-news");
  const [agentNewsExpanded, setAgentNewsExpanded] = useState(true);
  const [showPodcastManager, setShowPodcastManager] = useRoutePanel("podcasts");
  const [showAddPublication, setShowAddPublication] = useState(false);
  const [showPublicationManager, setShowPublicationManager] = useRoutePanel("publications");
  const [showAddXAccount, setShowAddXAccount] = useState(false);
  const [showXManager, setShowXManager] = useRoutePanel("x");
  const [showCrawlerManager, setShowCrawlerManager] = useRoutePanel("crawlers");
  const [showAddCrawler, setShowAddCrawler] = useState(false);
  const [showAddPolymarket, setShowAddPolymarket] = useState(false);
  const [showPolymarketManager, setShowPolymarketManager] = useRoutePanel("predictions");
  const [predictionsExpanded, setPredictionsExpanded] = useState(true);
  const [, setShowTagManager] = useRoutePanel("tags");
  const [showBookmarkImporter, setShowBookmarkImporter] = useState(false);
  const [showBookmarksManager, setShowBookmarksManager] = useRoutePanel("bookmarks");
  const [, setShowSettings] = useRoutePanel("settings");
  const [showNoteEditor, setShowNoteEditor] = useState(false);
  const [showNotesImporter, setShowNotesImporter] = useState(false);
  const [showNotesManager, setShowNotesManager] = useRoutePanel("notes");
  const [notesExpanded, setNotesExpanded] = useState(false);
  const [notesFeedId, setNotesFeedId] = useState<string | null>(null);
  const [noteFolders, setNoteFolders] = useState<string[]>([]);
  const [noteEditorFolder, setNoteEditorFolder] = useState<string | null>(null);
  const [noteImporterFolder, setNoteImporterFolder] = useState<string | null>(null);
  const [showQuickAddUrl, setShowQuickAddUrl] = useState(false);
  const [showStoryManager, setShowStoryManager] = useRoutePanel("stories");
  const [feedsExpanded, setFeedsExpanded] = useState(true);
  const [collapsedCategories, setCollapsedCategories] = useState<Set<string>>(new Set());
  const [newslettersExpanded, setNewslettersExpanded] = useState(true);
  const [sectionExpanded, setSectionExpanded] = useState<Record<string, boolean>>({});
  const [tagsExpanded, setTagsExpanded] = useState(true);
  const [storiesExpanded, setStoriesExpanded] = useState(true);
  const [youtubeExpanded, setYoutubeExpanded] = useState(true);
  const [podcastsExpanded, setPodcastsExpanded] = useState(true);
  const [publicationsExpanded, setPublicationsExpanded] = useState(true);
  const [xExpanded, setXExpanded] = useState(true);
  const [crawlersExpanded, setCrawlersExpanded] = useState(true);
  const [bookmarksExpanded, setBookmarksExpanded] = useState(true);
  const [marketsExpanded, setMarketsExpanded] = useState(true);
  const [weatherExpanded, setWeatherExpanded] = useState(true);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const navOrder = navigationOrder;
  const navHidden = navigationHidden;
  const [panel, setPanel] = useRouteField("panel");
  const navigationRef = useRef({ navOrder, navHidden });
  navigationRef.current = { navOrder, navHidden };
  const prefsLoaded = useRef(false);
  const saveTimeout = useRef<ReturnType<typeof setTimeout>>();

  const notesFeeds = feeds.filter((f) => f.feedType === "notes");

  const refreshNoteFolders = useCallback((feedId: string) => {
    getNoteFolders(feedId).then(setNoteFolders).catch(console.error);
  }, []);

  // Auto-load folders whenever the notes feed becomes available
  useEffect(() => {
    const notesFeed = feeds.find(f => f.feedType === "notes");
    if (notesFeed) {
      setNotesFeedId(notesFeed.id);
      refreshNoteFolders(notesFeed.id);
    }
  }, [feeds, refreshNoteFolders]);

  const ensureNotesFeed = useCallback(async () => {
    if (notesFeedId) return notesFeedId;
    const existingNotesFeed = feeds.find(f => f.feedType === "notes");
    const feed = existingNotesFeed || await getOrCreateNotesFeed().catch(() => null);
    if (feed) {
      setNotesFeedId(feed.id);
      onFeedsChanged();
      refreshNoteFolders(feed.id);
      return feed.id;
    }
    return null;
  }, [notesFeedId, feeds, onFeedsChanged, refreshNoteFolders]);


  // Load sidebar section states from preferences
  useEffect(() => {
    fetchUserPreferences().then((prefs) => {
      const s = prefs.sidebar_sections;
      if (s) {
        if (s.feeds !== undefined) setFeedsExpanded(s.feeds);
        if (s.newsletters !== undefined) setNewslettersExpanded(s.newsletters);
        if (s.tags !== undefined) setTagsExpanded(s.tags);
        if (s.stories !== undefined) setStoriesExpanded(s.stories);
        if (s.youtube !== undefined) setYoutubeExpanded(s.youtube);
        if (s.agent_news !== undefined) setAgentNewsExpanded(s.agent_news);
        if (s.podcasts !== undefined) setPodcastsExpanded(s.podcasts);
        if (s.publications !== undefined) setPublicationsExpanded(s.publications);
        if (s.x !== undefined) setXExpanded(s.x);
        if (s.crawlers !== undefined) setCrawlersExpanded(s.crawlers);
        if (s.bookmarks !== undefined) setBookmarksExpanded(s.bookmarks);
        if (s.notes !== undefined) setNotesExpanded(s.notes);
        if (s.markets !== undefined) setMarketsExpanded(s.markets);
        if (s.predictions !== undefined) setPredictionsExpanded(s.predictions);
        setSectionExpanded(Object.fromEntries(newsletters.map(({ nav }) => [nav.key, s[nav.key] !== false])));
        if (s.collapsedCategories) setCollapsedCategories(new Set(s.collapsedCategories));

      }
      prefsLoaded.current = true;
    }).catch(console.error);
  }, []);

  // Debounced save of sidebar section states
  const saveSectionStates = useCallback((sections: SidebarSectionState) => {
    if (!prefsLoaded.current) return;
    if (saveTimeout.current) clearTimeout(saveTimeout.current);
    saveTimeout.current = setTimeout(() => {
      saveUserPreferences({ sidebar_sections: { ...sections, ...navigationRef.current } }).catch(console.error);
    }, 500);
  }, []);

  // Navigation and the reader share the account-session inventory. Opening the
  // sidebar must not refetch the entire story collection after the MFA gate.
  const loadStories = onStoriesChanged;

  // Snapshot of every section's expansion state. Used by every saveSectionStates
  // call site so we can't accidentally drop a section's saved value (regression
  // we just had — `x`, `predictions`, and extension keys were missing from some sites).
  const currentSectionState = useCallback((override?: { section?: keyof SidebarSectionState; value?: boolean }): SidebarSectionState => {
    const get = (key: keyof SidebarSectionState, current: boolean): boolean =>
      override?.section === key ? !!override.value : current;
    return {
      feeds:       get("feeds", feedsExpanded),
      newsletters: get("newsletters", newslettersExpanded),
      tags:        get("tags", tagsExpanded),
      stories:     get("stories", storiesExpanded),
      youtube:     get("youtube", youtubeExpanded),
      agent_news: get("agent_news", agentNewsExpanded),
      podcasts:    get("podcasts", podcastsExpanded),
      publications:get("publications", publicationsExpanded),
      x:           get("x", xExpanded),
      crawlers:    get("crawlers", crawlersExpanded),
      bookmarks:   get("bookmarks", bookmarksExpanded),
      notes:       get("notes", notesExpanded),
      markets:     get("markets", marketsExpanded),
      predictions: get("predictions", predictionsExpanded),
      ...Object.fromEntries(newsletters.map(({ nav }) => [nav.key, get(nav.key, sectionExpanded[nav.key] ?? true)])),
      collapsedCategories: Array.from(collapsedCategories),
      navOrder,
      navHidden,
    };
  }, [feedsExpanded, newslettersExpanded, tagsExpanded, storiesExpanded, youtubeExpanded, podcastsExpanded, publicationsExpanded, agentNewsExpanded, xExpanded, crawlersExpanded, bookmarksExpanded, notesExpanded, marketsExpanded, predictionsExpanded, sectionExpanded, collapsedCategories, navOrder, navHidden]);

  const toggleSection = useCallback((section: keyof SidebarSectionState, current: boolean, setter: (v: boolean) => void) => {
    const next = !current;
    setter(next);
    saveSectionStates(currentSectionState({ section, value: next }));
  }, [currentSectionState, saveSectionStates]);

  // Split feeds by type
  const rssFeeds = feeds.filter((f) => (!f.feedType || f.feedType === "rss") && !f.url?.startsWith("bookmarks://"));
  const newsletterFeeds = feeds.filter(f => f.feedType === "newsletter" && !newsletterFor(f.feedSubtype));
  const youtubeFeeds = feeds.filter((f) => f.feedType === "youtube");
  const podcastFeeds = feeds.filter((f) => f.feedType === "podcast");
  const publicationFeeds = feeds.filter((f) => f.feedType === "publication");
  const xFeeds = feeds.filter((f) => f.feedType === "x");
  const crawlerFeeds = feeds.filter((f) => f.feedType === "crawler");
  const polymarketFeeds = feeds.filter((f) => f.feedType === "polymarket");
  // notesFeeds already declared above

  const handleSelect = (action: () => void) => { setPanel(null); action(); onClose?.(); };

  const navItem = (label: string, icon: React.ReactNode, isActive: boolean, onClick: () => void, badge?: number, errorCount?: number, key?: string) => (
    <button
      key={key}
      onClick={() => handleSelect(onClick)}
      className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
        isActive && !isSettingsPanel(panel) ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-surface-hover hover:text-foreground"
      }`}
    >
      {icon}
      <span className="flex-1 text-left truncate">{label}</span>
      {(errorCount ?? 0) >= 3 && (
        <span className={`text-xs px-1 rounded ${errorCount! >= 25 ? "text-destructive" : errorCount! >= 7 ? "text-orange-500" : "text-yellow-500"}`} title={`${errorCount} consecutive sync errors`}>!</span>
      )}
      {badge !== undefined && badge > 0 && (
        <span className="text-xs bg-primary text-primary-foreground px-1.5 py-0.5 rounded-full min-w-[20px] text-center">{badge}</span>
      )}
    </button>
  );

  return (
    <div className="h-full flex flex-col bg-background w-full overflow-hidden">
      <div className="px-3 pb-2 pt-[calc(1rem_+_env(safe-area-inset-top,0px))]">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => onSearchQueryChange(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); onSearchSubmit?.(); } }}
            enterKeyHint="search"
            placeholder="Search…"
            autoComplete="one-time-code"
            name="feed-search"
            className="w-full pl-9 pr-8 py-2 text-sm bg-secondary rounded-xl outline-none focus:ring-2 focus:ring-primary/40 text-foreground placeholder:text-muted-foreground transition-all"
          />
          {(searchQuery || searching) && (
            <button
              onClick={() => onSearchQueryChange("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded-full hover:bg-muted transition-colors"
            >
              {searching
                ? <span className="w-3.5 h-3.5 block border-2 border-muted-foreground/40 border-t-primary rounded-full animate-spin" />
                : <X className="w-3.5 h-3.5 text-muted-foreground" />
              }
            </button>
          )}
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-2 space-y-1 scrollbar-hide">
        {navItem("All Articles", <Newspaper className="w-4 h-4" />, viewMode === "all" && !selectedFeedId, () => { onSetViewMode("all"); onSelectFeed(null); })}
        {navItem("What's New", <Sparkles className="w-4 h-4" />, viewMode === "whatsnew", () => { onSetViewMode("whatsnew"); onSelectFeed(null); })}
        {navItem("Unread", <Eye className="w-4 h-4" />, viewMode === "unread" && !selectedFeedId, () => { onSetViewMode("unread"); onSelectFeed(null); })}
        {navItem("Starred", <Star className="w-4 h-4" />, viewMode === "starred", () => { onSetViewMode("starred"); onSelectFeed(null); })}

        {/* Weather widget — always visible, not customizable */}
        <WeatherWidget
          expanded={weatherExpanded}
          onToggle={() => setWeatherExpanded((v) => !v)}
        />

        {/* Dynamically ordered & filtered nav sections */}
        {navOrder.map((key) => {
          if (navHidden.includes(key)) return null;
          switch (key) {
            case "markets":
              return (
                <MarketWidget
                  key="markets"
                  expanded={marketsExpanded}
                  onToggle={() => toggleSection("markets", marketsExpanded, setMarketsExpanded)}
                  onFeedsChanged={onFeedsChanged}
                  onSelectFeed={(id) => { handleSelect(() => onSelectFeed(id)); }}
                  feeds={feeds.map(f => ({ id: f.id, url: f.url, excludeFromAll: f.excludeFromAll }))}
                />
              );
            case "stories":
              return (
                <div key="stories" className="pt-4">
                  <div className="flex items-center">
                    <button onClick={() => toggleSection("stories", storiesExpanded, setStoriesExpanded)} className="flex-1 flex items-center gap-2 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      <BookOpen className="w-3 h-3" /> Stories
                      <ChevronDown className={`w-3 h-3 ml-auto transition-transform ${storiesExpanded ? "" : "-rotate-90"}`} />
                    </button>
                    <button onClick={() => setShowCreateStory(true)} className="p-1 mr-1 rounded hover:bg-secondary transition-colors" title="New Story"><Plus className="w-3.5 h-3.5 text-muted-foreground" /></button>
                    <button onClick={() => setShowStoryManager(true)} className="p-1 mr-2 rounded hover:bg-secondary transition-colors" title="Manage Stories"><Settings className="w-3.5 h-3.5 text-muted-foreground" /></button>
                  </div>
                  {storiesExpanded && (
                    <div className="space-y-0.5 mt-1">
                      {navItem("All Stories", <BookOpen className="w-4 h-4"/>, viewMode==="story"&&!selectedStoryId,()=>onSetViewMode("story"))}
                      {stories.filter(s => !s.archived).map((s) => (
                        navItem(s.name, <span className="text-sm">{s.icon}</span>, viewMode === "story" && selectedStoryId === s.id, () => onSelectStory(s.id))
                      ))}
                      {stories.length === 0 && <p className="text-xs text-muted-foreground px-3 py-1">No stories yet</p>}
                    </div>
                  )}
                </div>
              );
            case "bookmarks":
              return (
                <div key="bookmarks" className="pt-4">
                  <div className="flex items-center">
                    <button onClick={() => toggleSection("bookmarks", bookmarksExpanded, setBookmarksExpanded)} className="flex-1 flex items-center gap-2 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      <Bookmark className="w-3 h-3" /> Bookmarks
                      <ChevronDown className={`w-3 h-3 ml-auto transition-transform ${bookmarksExpanded ? "" : "-rotate-90"}`} />
                    </button>
                    <button onClick={() => setShowQuickAddUrl(true)} className="p-1 mr-1 rounded hover:bg-secondary transition-colors" title="Quick Add URL"><Plus className="w-3.5 h-3.5 text-muted-foreground" /></button>
                    <button onClick={() => setShowBookmarkImporter(true)} className="p-1 mr-1 rounded hover:bg-secondary transition-colors" title="Import Bookmarks"><Upload className="w-3.5 h-3.5 text-muted-foreground" /></button>
                    <button onClick={() => setShowBookmarksManager(true)} className="p-1 mr-2 rounded hover:bg-secondary transition-colors" title="Manage Bookmark Sources"><Settings className="w-3.5 h-3.5 text-muted-foreground" /></button>
                  </div>
                  {bookmarksExpanded && (
                    <div className="space-y-0.5 mt-1">
                      {feeds.filter(f => f.url?.startsWith("bookmarks://")).map((feed) =>
                        navItem(feed.title, <span className="text-sm">{feed.url?.includes("pocket") ? "📥" : "🔖"}</span>, selectedFeedId === feed.id, () => onSelectFeed(feed.id))
                      )}
                      {feeds.filter(f => f.url?.startsWith("bookmarks://")).length === 0 && <p className="text-xs text-muted-foreground px-3 py-1">No bookmarks yet — click ↑ to import</p>}
                    </div>
                  )}
                </div>
              );
            case "feeds":
              return (
                <div key="feeds" className="pt-4">
                  <div className="flex items-center">
                    <button onClick={() => toggleSection("feeds", feedsExpanded, setFeedsExpanded)} className="flex-1 flex items-center gap-2 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      <Rss className="w-3 h-3" /> Feeds
                      <ChevronDown className={`w-3 h-3 ml-auto transition-transform ${feedsExpanded ? "" : "-rotate-90"}`} />
                    </button>
                    <button onClick={() => setShowAddFeed(true)} className="p-1 mr-1 rounded hover:bg-secondary transition-colors" title="Add Feed"><Plus className="w-3.5 h-3.5 text-muted-foreground" /></button>
                    <button onClick={() => setShowFeedManager(true)} className="p-1 mr-2 rounded hover:bg-secondary transition-colors" title="Manage Feeds"><Settings className="w-3.5 h-3.5 text-muted-foreground" /></button>
                  </div>
                  {feedsExpanded && (
                    <div className="space-y-0.5 mt-1">
                      {rssFeeds.length > 1 && navItem("All Feeds", <Rss className="w-4 h-4" />, selectedCategory === "__type:rss" && !selectedFeedId, () => { onSelectCategory("__type:rss"); })}
                      {(() => {
                        const grouped: Record<string, Feed[]> = {};
                        for (const feed of rssFeeds) {
                          const cat = feed.category || "Uncategorized";
                          if (!grouped[cat]) grouped[cat] = [];
                          grouped[cat].push(feed);
                        }
                        const categories = Object.keys(grouped).sort();
                        if (categories.length <= 1) {
                          return rssFeeds.map((feed) =>
                            navItem(feed.title, <span className="text-sm">{feed.icon}</span>, selectedFeedId === feed.id, () => onSelectFeed(feed.id), undefined, feed.syncStatus?.consecutive_errors)
                          );
                        }
                        return categories.map((cat) => {
                          const isCollapsed = collapsedCategories.has(cat);
                          const isCatSelected = selectedCategory === cat && !selectedFeedId;
                          return (
                            <div key={cat}>
                              <div className="flex items-center">
                                <button
                                  onClick={() => setCollapsedCategories((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(cat)) next.delete(cat); else next.add(cat);
                                    saveSectionStates({ ...currentSectionState(), collapsedCategories: Array.from(next) });
                                    return next;
                                  })}
                                  className="p-1 rounded hover:bg-secondary transition-colors flex-shrink-0"
                                >
                                  <ChevronDown className={`w-2.5 h-2.5 text-muted-foreground/70 transition-transform ${isCollapsed ? "-rotate-90" : ""}`} />
                                </button>
                                <button onClick={() => handleSelect(() => onSelectCategory(cat))} className={`flex-1 text-left px-2 py-1 text-[11px] font-medium rounded transition-colors ${isCatSelected ? "text-foreground bg-secondary" : "text-muted-foreground/70 hover:text-muted-foreground"}`}>
                                  {cat}
                                </button>
                              </div>
                              {!isCollapsed && grouped[cat].map((feed) =>
                                <div key={feed.id} className="pl-5">
                                  {navItem(feed.title, <span className="text-sm">{feed.icon}</span>, selectedFeedId === feed.id, () => onSelectFeed(feed.id), undefined, feed.syncStatus?.consecutive_errors)}
                                </div>
                              )}
                            </div>
                          );
                        });
                      })()}
                      {rssFeeds.length === 0 && <p className="text-xs text-muted-foreground px-3 py-1">No feeds yet</p>}
                    </div>
                  )}
                </div>
              );
            case "newsletters":
              return (
                <div key="newsletters" className="pt-4">
                  <div className="flex items-center">
                    <button onClick={() => toggleSection("newsletters", newslettersExpanded, setNewslettersExpanded)} className="flex-1 flex items-center gap-2 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      <Mail className="w-3 h-3" /> Newsletters
                      <ChevronDown className={`w-3 h-3 ml-auto transition-transform ${newslettersExpanded ? "" : "-rotate-90"}`} />
                    </button>
                    <button onClick={() => setShowNewsletter(true)} className="p-1 mr-1 rounded hover:bg-secondary transition-colors" title="Add Newsletter"><Plus className="w-3.5 h-3.5 text-muted-foreground" /></button>
                    <button onClick={() => setShowNewsletterManager(true)} className="p-1 mr-2 rounded hover:bg-secondary transition-colors" title="Manage Newsletters"><Settings className="w-3.5 h-3.5 text-muted-foreground" /></button>
                  </div>
                  {newslettersExpanded && (
                    <div className="space-y-0.5 mt-1">
                      {newsletterFeeds.length > 1 && navItem("All Newsletters", <Mail className="w-4 h-4" />, selectedCategory === "__type:newsletter" && !selectedFeedId, () => { onSelectCategory("__type:newsletter"); })}
                      {newsletterFeeds.map((feed) => navItem(feed.title, <span className="text-sm">📧</span>, selectedFeedId === feed.id, () => onSelectFeed(feed.id), undefined, feed.syncStatus?.consecutive_errors, feed.id))}
                      {newsletterFeeds.length === 0 && <p className="text-xs text-muted-foreground px-3 py-1">No newsletters yet</p>}
                    </div>
                  )}
                </div>
              );
            case "youtube":
              return (
                <div key="youtube" className="pt-4">
                  <div className="flex items-center">
                    <button onClick={() => toggleSection("youtube", youtubeExpanded, setYoutubeExpanded)} className="flex-1 flex items-center gap-2 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      <Youtube className="w-3 h-3" /> YouTube
                      <ChevronDown className={`w-3 h-3 ml-auto transition-transform ${youtubeExpanded ? "" : "-rotate-90"}`} />
                    </button>
                    <button onClick={() => setShowAddYouTube(true)} className="p-1 mr-1 rounded hover:bg-secondary transition-colors" title="Add YouTube Channel"><Plus className="w-3.5 h-3.5 text-muted-foreground" /></button>
                    <button onClick={() => setShowYouTubeManager(true)} className="p-1 mr-2 rounded hover:bg-secondary transition-colors" title="Manage YouTube Channels"><Settings className="w-3.5 h-3.5 text-muted-foreground" /></button>
                  </div>
                  {youtubeExpanded && (
                    <div className="space-y-0.5 mt-1">
                      {youtubeFeeds.length > 1 && navItem("All YouTube", <Youtube className="w-4 h-4" />, selectedCategory === "__type:youtube" && !selectedFeedId, () => { onSelectCategory("__type:youtube"); })}
                      {youtubeFeeds.map((feed) => navItem(feed.title, <span className="text-sm">🎬</span>, selectedFeedId === feed.id, () => onSelectFeed(feed.id), undefined, feed.syncStatus?.consecutive_errors))}
                      {youtubeFeeds.length === 0 && <p className="text-xs text-muted-foreground px-3 py-1">No channels yet</p>}
                    </div>
                  )}
                </div>
              );
            case "agent_news":
              return <div key="agent_news" className="pt-4">
                <div className="flex items-center">
                  <button onClick={() => toggleSection("agent_news", agentNewsExpanded, setAgentNewsExpanded)} className="flex-1 flex items-center gap-2 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    <Bot className="w-3 h-3" /> Agent News <ChevronDown className={`w-3 h-3 ml-auto transition-transform ${agentNewsExpanded ? "" : "-rotate-90"}`} />
                  </button>
                  <button onClick={() => setShowAgentNewsManager(true)} title="Create Agent News channel" className="p-1 rounded hover:bg-secondary"><Plus className="w-3.5 h-3.5 text-muted-foreground" /></button>
                  <button onClick={() => setShowAgentNewsManager(true)} title="Manage Agent News" className="p-1 mr-2 rounded hover:bg-secondary"><Settings className="w-3.5 h-3.5 text-muted-foreground" /></button>
                </div>
                {agentNewsExpanded && <div className="space-y-0.5 mt-1">
                  {navItem("All Agent News", <Bot className="w-4 h-4" />, selectedCategory === "__type:agent_news" && !selectedFeedId, () => onSelectCategory("__type:agent_news"))}
                  {feeds.filter(f => f.feedType === "agent_news").map(feed => navItem(feed.title, <Bot className="w-4 h-4" />, selectedFeedId === feed.id, () => onSelectFeed(feed.id)))}
                </div>}
              </div>;
            case "podcasts":
              return (
                <div key="podcasts" className="pt-4">
                  <div className="flex items-center">
                    <button onClick={() => toggleSection("podcasts", podcastsExpanded, setPodcastsExpanded)} className="flex-1 flex items-center gap-2 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      <Headphones className="w-3 h-3" /> Podcasts
                      <ChevronDown className={`w-3 h-3 ml-auto transition-transform ${podcastsExpanded ? "" : "-rotate-90"}`} />
                    </button>
                    <button onClick={() => setShowAddPodcast(true)} className="p-1 mr-1 rounded hover:bg-secondary transition-colors" title="Follow Podcast"><Plus className="w-3.5 h-3.5 text-muted-foreground" /></button>
                    <button onClick={() => setShowPodcastManager(true)} className="p-1 mr-2 rounded hover:bg-secondary transition-colors" title="Manage Podcasts"><Settings className="w-3.5 h-3.5 text-muted-foreground" /></button>
                  </div>
                  {podcastsExpanded && (
                    <div className="space-y-0.5 mt-1">
                      {podcastFeeds.length > 1 && navItem("All Podcasts", <Headphones className="w-4 h-4" />, selectedCategory === "__type:podcast" && !selectedFeedId, () => { onSelectCategory("__type:podcast"); })}
                      {podcastFeeds.map((feed) => navItem(feed.title, <span className="text-sm">🎙️</span>, selectedFeedId === feed.id, () => onSelectFeed(feed.id), undefined, feed.syncStatus?.consecutive_errors))}
                      {podcastFeeds.length === 0 && <p className="text-xs text-muted-foreground px-3 py-1">No podcasts yet</p>}
                    </div>
                  )}
                </div>
              );
            case "publications":
              return (
                <div key="publications" className="pt-4">
                  <div className="flex items-center">
                    <button onClick={() => toggleSection("publications", publicationsExpanded, setPublicationsExpanded)} className="flex-1 flex items-center gap-2 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      <BookOpen className="w-3 h-3" /> Publications
                      <ChevronDown className={`w-3 h-3 ml-auto transition-transform ${publicationsExpanded ? "" : "-rotate-90"}`} />
                    </button>
                    <button onClick={() => setShowAddPublication(true)} className="p-1 mr-1 rounded hover:bg-secondary transition-colors" title="Add publication"><Plus className="w-3.5 h-3.5 text-muted-foreground" /></button>
                    <button onClick={() => setShowPublicationManager(true)} className="p-1 mr-2 rounded hover:bg-secondary transition-colors" title="Manage publications"><Settings className="w-3.5 h-3.5 text-muted-foreground" /></button>
                  </div>
                  {publicationsExpanded && (
                    <div className="space-y-0.5 mt-1">
                      {publicationFeeds.length > 1 && navItem("All Publications", <BookOpen className="w-4 h-4" />, selectedCategory === "__type:publication" && !selectedFeedId, () => { onSelectCategory("__type:publication"); })}
                      {publicationFeeds.map((feed) => navItem(feed.title, <span className="text-sm">📚</span>, selectedFeedId === feed.id, () => onSelectFeed(feed.id), undefined, feed.syncStatus?.consecutive_errors))}
                      {publicationFeeds.length === 0 && <p className="text-xs text-muted-foreground px-3 py-1">No publications yet</p>}
                    </div>
                  )}
                </div>
              );
              case "x":
                return (
                  <div key="x" className="pt-4">
                    <div className="flex items-center">
                      <button onClick={() => toggleSection("x", xExpanded, setXExpanded)} className="flex-1 flex items-center gap-2 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        <span className="text-xs leading-none font-bold">𝕏</span> X
                        <ChevronDown className={`w-3 h-3 ml-auto transition-transform ${xExpanded ? "" : "-rotate-90"}`} />
                      </button>
                      <button onClick={() => setShowAddXAccount(true)} className="p-1 mr-1 rounded hover:bg-secondary transition-colors" title="Add X Account"><Plus className="w-3.5 h-3.5 text-muted-foreground" /></button>
                      <button onClick={() => setShowXManager(true)} className="p-1 mr-2 rounded hover:bg-secondary transition-colors" title="Manage X Accounts"><Settings className="w-3.5 h-3.5 text-muted-foreground" /></button>
                    </div>
                    {xExpanded && (
                      <div className="space-y-0.5 mt-1">
                        {xFeeds.length > 1 && navItem("All X Posts", <span className="text-sm font-bold">𝕏</span>, selectedCategory === "__type:x" && !selectedFeedId, () => { onSelectCategory("__type:x"); })}
                        {xFeeds.map((feed) => navItem(feed.title, <span className="text-sm">𝕏</span>, selectedFeedId === feed.id, () => onSelectFeed(feed.id), undefined, feed.syncStatus?.consecutive_errors))}
                        {xFeeds.length === 0 && <p className="text-xs text-muted-foreground px-3 py-1">No accounts yet</p>}
                      </div>
                    )}
                  </div>
                );
              case "crawlers":
              return (
                <div key="crawlers" className="pt-4">
                  <div className="flex items-center">
                    <button onClick={() => toggleSection("crawlers", crawlersExpanded, setCrawlersExpanded)} className="flex-1 flex items-center gap-2 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      <Globe className="w-3 h-3" /> Crawlers
                      <ChevronDown className={`w-3 h-3 ml-auto transition-transform ${crawlersExpanded ? "" : "-rotate-90"}`} />
                    </button>
                    <button onClick={() => setShowAddCrawler(true)} className="p-1 mr-1 rounded hover:bg-secondary transition-colors" title="Add Crawler"><Plus className="w-3.5 h-3.5 text-muted-foreground" /></button>
                    <button onClick={() => setShowCrawlerManager(true)} className="p-1 mr-2 rounded hover:bg-secondary transition-colors" title="Manage Crawlers"><Settings className="w-3.5 h-3.5 text-muted-foreground" /></button>
                  </div>
                  {crawlersExpanded && (
                    <div className="space-y-0.5 mt-1">
                      {crawlerFeeds.map((feed) => navItem(feed.title, <span className="text-sm">🕷️</span>, selectedFeedId === feed.id, () => onSelectFeed(feed.id), undefined, feed.syncStatus?.consecutive_errors))}
                      {crawlerFeeds.length === 0 && <p className="text-xs text-muted-foreground px-3 py-1">No crawlers yet</p>}
                    </div>
                  )}
                </div>
              );
            case "predictions":
              return (
                <div key="predictions" className="pt-4">
                  <div className="flex items-center">
                    <button onClick={() => toggleSection("predictions", predictionsExpanded, setPredictionsExpanded)} className="flex-1 flex items-center gap-2 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      <LineChart className="w-3 h-3" /> Predictions
                      <ChevronDown className={`w-3 h-3 ml-auto transition-transform ${predictionsExpanded ? "" : "-rotate-90"}`} />
                    </button>
                    <button onClick={() => setShowAddPolymarket(true)} className="p-1 mr-1 rounded hover:bg-secondary transition-colors" title="Track Polymarket event"><Plus className="w-3.5 h-3.5 text-muted-foreground" /></button>
                    <button onClick={() => setShowPolymarketManager(true)} className="p-1 mr-2 rounded hover:bg-secondary transition-colors" title="Manage prediction trackers"><Settings className="w-3.5 h-3.5 text-muted-foreground" /></button>
                  </div>
                  {predictionsExpanded && (
                    <div className="space-y-0.5 mt-1">
                      {polymarketFeeds.map((feed) => navItem(feed.title, <LineChart className="w-4 h-4" />, selectedFeedId === feed.id, () => onSelectFeed(feed.id), undefined, feed.syncStatus?.consecutive_errors))}
                      {polymarketFeeds.length === 0 && <p className="text-xs text-muted-foreground px-3 py-1">No prediction markets tracked</p>}
                    </div>
                  )}
                </div>
              );
            case "notes":
              return (
                <div key="notes" className="pt-4">
                  <div className="flex items-center">
                    <button onClick={() => toggleSection("notes", notesExpanded, setNotesExpanded)} className="flex-1 flex items-center gap-2 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      <NotebookPen className="w-3 h-3" /> Notes
                      <ChevronDown className={`w-3 h-3 ml-auto transition-transform ${notesExpanded ? "" : "-rotate-90"}`} />
                    </button>
                    <button onClick={async () => { const id = await ensureNotesFeed(); if (id) { setNoteEditorFolder(selectedNoteFolder); setShowNoteEditor(true); } }} className="p-1 mr-1 rounded hover:bg-secondary transition-colors" title="New Note"><Plus className="w-3.5 h-3.5 text-muted-foreground" /></button>
                    <button onClick={async () => { const id = await ensureNotesFeed(); if (id) { setNoteImporterFolder(selectedNoteFolder); setShowNotesImporter(true); } }} className="p-1 mr-1 rounded hover:bg-secondary transition-colors" title="Import Notes"><FileUp className="w-3.5 h-3.5 text-muted-foreground" /></button>
                    <button onClick={async () => { await ensureNotesFeed(); setShowNotesManager(true); }} className="p-1 mr-2 rounded hover:bg-secondary transition-colors" title="Manage Notes"><Settings className="w-3.5 h-3.5 text-muted-foreground" /></button>
                  </div>
                  {notesExpanded && (
                    <div className="space-y-0.5 mt-1">
                      {notesFeeds.map((feed) => (
                        <div key={feed.id}>
                          {navItem("All Notes", <span className="text-sm">📝</span>, selectedFeedId === feed.id && !selectedNoteFolder, () => { onSelectFeed(feed.id); onSelectNoteFolder(null); })}
                          {noteFolders.map((folder) => {
                            const isCollapsed = collapsedFolders.has(folder);
                            const isActive = selectedFeedId === feed.id && selectedNoteFolder === folder;
                            return (
                              <div key={folder} className="pl-2">
                                <div className="flex items-center">
                                  <button className="p-1 rounded hover:bg-secondary transition-colors flex-shrink-0" onClick={() => setCollapsedFolders(prev => { const next = new Set(prev); if (next.has(folder)) next.delete(folder); else next.add(folder); return next; })}>
                                    <ChevronDown className={`w-2.5 h-2.5 text-muted-foreground/70 transition-transform ${isCollapsed ? "-rotate-90" : ""}`} />
                                  </button>
                                  <button onClick={() => handleSelect(() => { onSelectFeed(feed.id); onSelectNoteFolder(folder); })} className={`flex-1 flex items-center gap-2 px-2 py-1.5 rounded-lg text-sm font-medium transition-colors ${isActive ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-surface-hover hover:text-foreground"}`}>
                                    {isActive ? <FolderOpen className="w-3.5 h-3.5 flex-shrink-0" /> : <Folder className="w-3.5 h-3.5 flex-shrink-0" />}
                                    <span className="truncate">{folder}</span>
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ))}
                      {notesFeeds.length === 0 && <p className="text-xs text-muted-foreground px-3 py-1">No notes yet — click + to create</p>}
                    </div>
                  )}
                </div>
              );
            default: {
              const adapter = newsletters.find(n => n.nav.key === key);
              if (!adapter) return null;
              const expanded = sectionExpanded[key] ?? true;
              const sectionFeeds = feeds.filter(f => f.feedType === "newsletter" && f.feedSubtype === adapter.subtype);
              return (
                <div key={key} className="pt-4">
                  <div className="flex items-center">
                    <button onClick={() => toggleSection(key, expanded, value => setSectionExpanded(prev => ({ ...prev, [key]: value })))} className="flex-1 flex items-center gap-2 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      <adapter.Icon className="w-3 h-3" /> {adapter.nav.label}
                      <ChevronDown className={`w-3 h-3 ml-auto transition-transform ${expanded ? "" : "-rotate-90"}`} />
                    </button>
                    <button onClick={() => setShowNewsletterManager(true)} className="p-1 rounded hover:bg-secondary transition-colors" title={`Manage newsletters and ${adapter.nav.label.toLowerCase()}`}><Settings className="w-3.5 h-3.5 text-muted-foreground" /></button>
                    <button onClick={() => setAddingSubtype(adapter.subtype)} className="p-1 mr-2 rounded hover:bg-secondary transition-colors" title={`Add ${adapter.nav.label} Feed`}><Plus className="w-3.5 h-3.5 text-muted-foreground" /></button>
                  </div>
                  {expanded && (
                    <div className="space-y-0.5 mt-1">
                      {sectionFeeds.map((feed) => navItem(feed.title, <span className="text-sm">{adapter.nav.emoji}</span>, selectedFeedId === feed.id, () => onSelectFeed(feed.id), undefined, feed.syncStatus?.consecutive_errors, feed.id))}
                      {sectionFeeds.length === 0 && (
                        <p className="text-xs text-muted-foreground px-3 py-1">{adapter.emptyText}</p>
                      )}
                    </div>
                  )}
                </div>
              );
            }
          }
        })}
      </nav>

      <div className="p-3 border-t border-border space-y-2 safe-bottom">
        <button onClick={() => { setShowSettings(true); onClose?.(); }} aria-current={isSettingsPanel(panel) ? "page" : undefined} className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg bg-secondary text-foreground text-sm font-medium hover:bg-surface-hover transition-colors">
          <Settings className="w-4 h-4" /> Settings
        </button>
        <button onClick={signOut} className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-sm text-muted-foreground hover:bg-secondary transition-colors">
          <LogOut className="w-4 h-4" /> Sign Out
        </button>
      </div>

      {showNewsletter && <AddNewsletter onClose={() => setShowNewsletter(false)} onFeedAdded={() => { onFeedsChanged(); onArticlesChanged(); }} />}
      {AddStructuredFeed && <Suspense fallback={null}><AddStructuredFeed onClose={() => setAddingSubtype(null)} onFeedAdded={() => { onFeedsChanged(); onArticlesChanged(); }} /></Suspense>}
      {showAddFeed && <AddFeedDialog open={showAddFeed} onOpenChange={setShowAddFeed} onFeedAdded={() => { onFeedsChanged(); onArticlesChanged(); }} />}
      {showAddYouTube && <AddYouTubeChannel open={showAddYouTube} onOpenChange={setShowAddYouTube} onChannelAdded={() => { onFeedsChanged(); onArticlesChanged(); }} />}
      {showAddPodcast && <AddPodcastDialog open={showAddPodcast} onOpenChange={setShowAddPodcast} onPodcastAdded={() => { onFeedsChanged(); onArticlesChanged(); }} />}
      {showAddPublication && <AddPublicationDialog open={showAddPublication} onOpenChange={setShowAddPublication} feeds={feeds} onAdded={() => { onFeedsChanged(); onArticlesChanged(); }} />}
      {showFeedManager && <FeedManager open={showFeedManager} onOpenChange={setShowFeedManager} feeds={feeds} onFeedsChanged={() => { onFeedsChanged(); onArticlesChanged(); }} />}
      {showNewsletterManager && <NewsletterManager open={showNewsletterManager} onOpenChange={setShowNewsletterManager} feeds={feeds.filter(f => f.feedType === "newsletter")} onFeedsChanged={() => { onFeedsChanged(); onArticlesChanged(); }} />}
      {showXManager && <XManager open={showXManager} onOpenChange={setShowXManager} feeds={feeds.filter(f => f.feedType === "x")} onFeedsChanged={() => { onFeedsChanged(); onArticlesChanged(); }} />}
      {showYouTubeManager && <YouTubeManager open={showYouTubeManager} onOpenChange={setShowYouTubeManager} feeds={feeds.filter(f => f.feedType === "youtube")} onFeedsChanged={() => { onFeedsChanged(); onArticlesChanged(); }} />}
      {showAgentNewsManager && <AgentNewsManager open={showAgentNewsManager} onOpenChange={setShowAgentNewsManager} feeds={feeds} onFeedsChanged={() => { onFeedsChanged(); onArticlesChanged(); }} />}
      {showPodcastManager && <PodcastManager open={showPodcastManager} onOpenChange={setShowPodcastManager} feeds={feeds.filter(f => f.feedType === "podcast")} onFeedsChanged={() => { onFeedsChanged(); onArticlesChanged(); }} />}
      {showPublicationManager && <PublicationManager open={showPublicationManager} onOpenChange={setShowPublicationManager} feeds={feeds} onChanged={() => { onFeedsChanged(); onArticlesChanged(); }} />}
      {showCrawlerManager && <Suspense fallback={null}><CrawlerManager open={showCrawlerManager} onOpenChange={setShowCrawlerManager} feeds={feeds} onFeedsChanged={() => { onFeedsChanged(); onArticlesChanged(); }} onArticlesChanged={onArticlesChanged} /></Suspense>}
      {showAddCrawler && <AddCrawlerDialog open={showAddCrawler} onClose={() => setShowAddCrawler(false)} onAdded={() => { onFeedsChanged(); onArticlesChanged(); }} />}
      {showAddPolymarket && <AddPolymarketDialog open={showAddPolymarket} onClose={() => setShowAddPolymarket(false)} onAdded={() => { onFeedsChanged(); onArticlesChanged(); }} />}
      {showPolymarketManager && <PolymarketManager open={showPolymarketManager} onOpenChange={setShowPolymarketManager} feeds={feeds} onFeedsChanged={onFeedsChanged} onArticlesChanged={onArticlesChanged} />}
      {showAddXAccount && <AddXAccount open={showAddXAccount} onOpenChange={setShowAddXAccount} onAccountAdded={() => { onFeedsChanged(); onArticlesChanged(); }} />}
      {showBookmarkImporter && <BookmarkImporter onClose={() => setShowBookmarkImporter(false)} onImported={() => { onFeedsChanged(); onArticlesChanged(); }} />}
      {showBookmarksManager && <BookmarksManager open={showBookmarksManager} onOpenChange={setShowBookmarksManager} feeds={feeds} onFeedsChanged={onFeedsChanged} onArticlesChanged={onArticlesChanged} />}
      {showNotesManager && <NotesManager open={showNotesManager} onOpenChange={setShowNotesManager} feeds={feeds} onFeedsChanged={onFeedsChanged} onArticlesChanged={onArticlesChanged} />}
      {showCreateStory && (
        <CreateStoryDialog
          open={showCreateStory}
          onOpenChange={setShowCreateStory}
          onCreated={(s) => { loadStories(); onSelectStory(s.id); onClose?.(); }}
        />
      )}
      {showStoryManager && <StoryManager open={showStoryManager} onOpenChange={setShowStoryManager} stories={stories} onStoriesChanged={loadStories} />}
      {showQuickAddUrl && (
        <QuickAddUrl
          open={showQuickAddUrl}
          onOpenChange={setShowQuickAddUrl}
          tags={tags}
          feeds={feeds}
          onDone={() => { onFeedsChanged(); onArticlesChanged(); }}
        />
      )}
      {showNoteEditor && notesFeedId && (
        <NoteEditor
          open={showNoteEditor}
          onOpenChange={setShowNoteEditor}
          notesFeedId={notesFeedId}
          defaultFolder={noteEditorFolder}
          onSaved={() => { onArticlesChanged(); onFeedsChanged(); refreshNoteFolders(notesFeedId); }}
        />
      )}
      {showNotesImporter && notesFeedId && (
        <NotesImporter
          open={showNotesImporter}
          onOpenChange={setShowNotesImporter}
          notesFeedId={notesFeedId}
          defaultFolder={noteImporterFolder}
          onImported={() => { onArticlesChanged(); onFeedsChanged(); refreshNoteFolders(notesFeedId); }}
        />
      )}
    </div>
  );
}
