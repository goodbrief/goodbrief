import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import SettingsSectionBody from "./settings/SettingsSectionBody";
import SettingsSectionHeader from "./settings/SettingsSectionHeader";
import { useSettingsSurface } from "./settings/SettingsSurface";
import { useState, useEffect, useCallback, useRef } from "react";
import { RefreshCw, AlertTriangle, AlertCircle, Info, CheckCircle2, ChevronDown, ChevronRight, Users, Rss, FileText, Zap, Clock, Filter, Search, Download, ShieldCheck, Activity, CheckCheck, Check } from "lucide-react";
import { http } from "@/lib/http";
import { useToast } from "@/hooks/use-toast";
import LlmUsagePanel from "./LlmUsagePanel";
import AdminHealthReport from './AdminHealthReport';
import AdminIncidents from './AdminIncidents';

interface ErrorLog {
  id: string;
  created_at: string;
  source: string;
  function_name: string | null;
  user_id: string | null;
  level: string;
  message: string;
  details: Record<string, unknown> | null;
  is_read: boolean;
  is_critical?: boolean;
  alert_sent_at?: string | null;
}

interface UserRecord {
  id: string;
  email: string;
  created_at: string;
  last_sign_in_at: string | null;
  display_name: string | null;
  feed_count: number;
  article_count: number;
  last_activity: string | null;
  roles: string[];
  banned: boolean;
  approved: boolean;
  approval_status: "approved" | "pending" | "disabled";
}

interface Stats {
  errorStats: Record<string, Record<string, number>>;
  criticalCount?: number;
  userCount: number;
  feedCount: number;
  articleCount: number;
}

interface AdminErrorDashboardProps {
  open: boolean;
  onClose: () => void;
  onBack?: () => void;
}

const LEVEL_CONFIG: Record<string, { icon: React.ReactNode; color: string; bg: string }> = {
  error: { icon: <AlertCircle className="w-3.5 h-3.5" />, color: "text-destructive", bg: "bg-destructive/10" },
  warn: { icon: <AlertTriangle className="w-3.5 h-3.5" />, color: "text-yellow-600 dark:text-yellow-400", bg: "bg-yellow-500/10" },
  warning: { icon: <AlertTriangle className="w-3.5 h-3.5" />, color: "text-yellow-600 dark:text-yellow-400", bg: "bg-yellow-500/10" },
  info: { icon: <Info className="w-3.5 h-3.5" />, color: "text-blue-500", bg: "bg-blue-500/10" },
};

const SOURCE_COLORS: Record<string, string> = {
  api: "text-purple-500",
  edge_function: "text-purple-500",
  cron: "text-orange-500",
  client: "text-blue-500",
  auth: "text-green-500",
  pwa: "text-cyan-500",
};

function normalizedLevel(level: string): string {
  return level === "warning" ? "warn" : level;
}

function timeAgoShort(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

function formatDate(iso: string,timeZone?: string): string {
  return new Date(iso).toLocaleDateString("en-US", { timeZone, year: "numeric", month: "short", day: "numeric" });
}

export default function AdminErrorDashboard({ open, onClose, onBack }: AdminErrorDashboardProps) {
  const { displayZone: timeZone } = useReaderTimeZone();
  const surface = useSettingsSurface();
  const { toast } = useToast();
  const [logs, setLogs] = useState<ErrorLog[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [manualApproval, setManualApproval] = useState(false);
  const [approvalEmail, setApprovalEmail] = useState("");
  const [approving, setApproving] = useState(false);
  const [usersLoading, setUsersLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<"overview" | "logs" | "api" | "cron" | "auth" | "client" | "pwa" | "users" | "llm">("overview");
  const [filterLevel, setFilterLevel] = useState<string>("");
  const [includeManaged,setIncludeManaged]=useState(false);
  const [filterSource, setFilterSource] = useState<string>("");
  const [filterUnread, setFilterUnread] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [userSearch, setUserSearch] = useState("");
  const [expandedLog, setExpandedLog] = useState<string | null>(null);
  const [sinceFilter, setSinceFilter] = useState<string>("24h");
  const [markingRead, setMarkingRead] = useState<string | null>(null);
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [unreadErrorCount, setUnreadErrorCount] = useState(0);
  const logRequest = useRef(0);
  const exactLogId=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(searchQuery)?searchQuery:'';

  const getSinceDate = (filter: string): string => {
    if (filter === "all") return "all";
    const now = Date.now();
    const map: Record<string, number> = {
      "1h": 60 * 60 * 1000,
      "6h": 6 * 60 * 60 * 1000,
      "24h": 24 * 60 * 60 * 1000,
      "7d": 7 * 24 * 60 * 60 * 1000,
      "30d": 30 * 24 * 60 * 60 * 1000,
    };
    return new Date(now - (map[filter] || map["24h"])).toISOString();
  };

  const getAuthHeaders = async () => {
    const { getIdToken } = await import("@/lib/firebase-auth");
    const token = await getIdToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  };

  const getBaseUrl = () => {
    return `${import.meta.env.VITE_API_URL || ""}/api/admin/error-logs`;
  };

  const fetchLogs = useCallback(async () => {
    const request = ++logRequest.current;
    setLoading(true);
    setStats(null);
    try {
      const headers = await getAuthHeaders();
      const since = getSinceDate(sinceFilter);
      const sourceParam = activeTab !== "overview" && activeTab !== "logs" && activeTab !== "users" && activeTab !== "llm" ? `&source=${activeTab}` : "";
      const levelParam = filterLevel ? `&level=${filterLevel}` : "";
      const diagnosticsParam = (activeTab === "pwa" ? "&include_diagnostics=true" : "")+(includeManaged?'&include_managed=true':'');
      const baseUrl = getBaseUrl();

      const [logsResp, statsResp] = await Promise.all([
        fetch(`${baseUrl}?action=list_logs&limit=500&since=${since}${sourceParam}${levelParam}${diagnosticsParam}${exactLogId?`&log_id=${exactLogId}`:''}`, { headers: { ...headers, "Content-Type": "application/json" } }),
        fetch(`${baseUrl}?action=stats&since=${since}${diagnosticsParam}`, { headers: { ...headers, "Content-Type": "application/json" } }),
      ]);

      if (!logsResp.ok || !statsResp.ok) throw new Error("Could not load logs and statistics. Please retry.");

      if (logsResp.ok) {
        const data = await logsResp.json();
        if (request === logRequest.current) setLogs(data.logs || []);
      }
      if (statsResp.ok) {
        const data = await statsResp.json();
        if (request === logRequest.current) setStats(data);
      }
    } catch (err: unknown) {
      if (request === logRequest.current) toast({ title: "Failed to load admin data", description: errorMessage(err), variant: "destructive" });
    } finally {
      if (request === logRequest.current) setLoading(false);
    }
  }, [activeTab, filterLevel, sinceFilter, toast,includeManaged,exactLogId]);

  const fetchUsers = useCallback(async () => {
    setUsersLoading(true);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch(`${getBaseUrl()}?action=list_users`, {
        headers: { ...headers, "Content-Type": "application/json" },
      });
      if (resp.ok) {
        const data = await resp.json();
        setUsers(data.users || []);
        setManualApproval(data.manual_approval === true);
      } else {
        throw new Error(`HTTP ${resp.status}`);
      }
    } catch (err: unknown) {
      toast({ title: "Failed to load users", description: errorMessage(err), variant: "destructive" });
    } finally {
      setUsersLoading(false);
    }
  }, [toast]);

  const approveSignup = async (event: React.FormEvent) => {
    event.preventDefault();
    setApproving(true);
    try {
      await http.post<{ approved: true }>("/api/admin/approve-signup", { email: approvalEmail.trim() });
      setApprovalEmail("");
      toast({ title: "Signup approved" });
      await fetchUsers();
    } catch (err) {
      toast({ title: "Could not approve signup", description: errorMessage(err), variant: "destructive" });
    } finally {
      setApproving(false);
    }
  };

  // Fetch stable unread error count from the typed admin endpoint — not
  // affected by tab/filter changes.
  const fetchUnreadCount = useCallback(async () => {
    try {
      const data = await http.get<{ count: number }>(`/api/admin/error-logs/unread-count?include_managed=${includeManaged}`);
      setUnreadErrorCount(data?.count ?? 0);
    } catch {
      // The old shim call swallowed errors and yielded 0 — keep that behavior.
      setUnreadErrorCount(0);
    }
  }, [includeManaged]);

  useEffect(() => {
    if (open) fetchUnreadCount();
  }, [open, fetchUnreadCount]);

  useEffect(() => {
    if (!open) return;
    if (activeTab === "users") {
      fetchUsers();
    } else if (activeTab === "llm") {
      // LlmUsagePanel fetches its own data
    } else {
      fetchLogs();
    }
  }, [open, activeTab, fetchLogs, fetchUsers]);

  const markAsRead = async (logId: string) => {
    setMarkingRead(logId);
    try {
      await http.post("/api/admin/error-logs/mark-read", { ids: [logId] });
      setLogs(prev => prev.map(l => l.id === logId ? { ...l, is_read: true } : l));
      await fetchUnreadCount();
    } catch (err: unknown) {
      toast({ title: "Failed to mark as read", description: errorMessage(err), variant: "destructive" });
    } finally {
      setMarkingRead(null);
    }
  };

  const markAllAsRead = async () => {
    const unreadIds = filteredLogs.filter(l => !l.is_read).map(l => l.id);
    if (unreadIds.length === 0) return;
    setMarkingAllRead(true);
    try {
      await http.post("/api/admin/error-logs/mark-read", { ids: unreadIds });
      setLogs(prev => prev.map(l => unreadIds.includes(l.id) ? { ...l, is_read: true } : l));
      await fetchUnreadCount();
      toast({ title: `Marked ${unreadIds.length} log${unreadIds.length !== 1 ? "s" : ""} as read` });
    } catch (err: unknown) {
      toast({ title: "Failed to mark all as read", description: errorMessage(err), variant: "destructive" });
    } finally {
      setMarkingAllRead(false);
    }
  };

  const filteredLogs = logs.filter(log => {
    if (filterLevel && normalizedLevel(log.level) !== normalizedLevel(filterLevel)) return false;
    const logSource = log.source === "edge_function" ? "api" : log.source;
    if (filterSource && logSource !== filterSource) return false;
    if (filterUnread && log.is_read) return false;
    if (activeTab !== "overview" && activeTab !== "logs" && activeTab !== "users" && activeTab !== "llm" && logSource !== activeTab) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      return (
        log.id.toLowerCase()===q ||
        log.message.toLowerCase().includes(q) ||
        (log.function_name?.toLowerCase().includes(q) ?? false) ||
        (log.user_id?.toLowerCase().includes(q) ?? false)
      );
    }
    return true;
  });

  const filteredUsers = users.filter(u => {
    if (!userSearch) return true;
    const q = userSearch.toLowerCase();
    return (
      u.email.toLowerCase().includes(q) ||
      (u.display_name?.toLowerCase().includes(q) ?? false) ||
      u.id.toLowerCase().includes(q)
    );
  });

  const exportLogs = () => {
    const csv = [
      "id,created_at,level,source,function_name,user_id,is_read,message",
      ...filteredLogs.map(l =>
        [l.id, l.created_at, l.level, l.source, l.function_name || "", l.user_id || "", l.is_read, `"${l.message.replace(/"/g, '""')}"`].join(",")
      ),
    ].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `error-logs-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportUsers = () => {
    const csv = [
      "id,email,display_name,created_at,last_sign_in_at,feeds,articles,roles",
      ...filteredUsers.map(u =>
        [u.id, u.email, u.display_name || "", u.created_at, u.last_sign_in_at || "", u.feed_count, u.article_count, u.roles.join("|")].join(",")
      ),
    ].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `users-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Derive total error count from stats (stable across tab switches) rather than the filtered logs array
  const totalErrors = stats
    ? Object.values(stats.errorStats).reduce((sum, s) => sum + (s.error || 0), 0)
    : logs.filter(l => l.level === "error").length;
  const unreadCount = filteredLogs.filter(l => !l.is_read).length;

  const TABS = [
    { id: "overview", label: "Overview" },
    { id: "logs", label: "All Logs" },
    { id: "api", label: "API" },
    { id: "cron", label: "Cron Jobs" },
    { id: "auth", label: "Auth" },
    { id: "client", label: "Client" },
    { id: "pwa", label: "Diagnostics" },
    { id: "users", label: "Users" },
    { id: "llm", label: "LLM Usage" },
  ] as const;

  if (!open) return null;

  const isLogTab = activeTab !== "overview" && activeTab !== "users" && activeTab !== "llm";
  const currentLoading = activeTab === "users" ? usersLoading : activeTab === "llm" ? false : loading;

  return (
    <Modal label="Administration" onClose={onClose} enabled={!surface.embedded}><div className={surface.outer}>
      <div className={surface.inner("bg-background rounded-2xl w-full max-w-5xl max-h-[90vh] flex flex-col shadow-2xl")}>
        {/* Header */}
        <SettingsSectionHeader title="Administration" onBack={onBack} onClose={onClose}><div className="flex items-center gap-2">
            {activeTab !== "users" && activeTab !== "llm" && (
              <select
                value={sinceFilter}
                onChange={e => setSinceFilter(e.target.value)}
                className="text-xs bg-secondary rounded-lg px-2 py-1.5 outline-none text-foreground cursor-pointer"
              >
                <option value="1h">Last 1h</option>
                <option value="6h">Last 6h</option>
                <option value="24h">Last 24h</option>
                <option value="7d">Last 7d</option>
                <option value="30d">Last 30d</option>
                <option value="all">All time</option>
              </select>
            )}
            <button
              onClick={activeTab === "users" ? fetchUsers : fetchLogs}
              disabled={currentLoading}
              className="p-2 rounded-lg hover:bg-secondary transition-colors"
              title="Refresh"
            >
              <RefreshCw className={`w-4 h-4 text-muted-foreground ${currentLoading ? "animate-spin" : ""}`} />
            </button>

          </div></SettingsSectionHeader>

        <label className="px-6 py-2 text-xs text-muted-foreground flex gap-2 items-center border-b border-border"><input type="checkbox" checked={includeManaged} onChange={e=>setIncludeManaged(e.target.checked)}/>Include automatically managed source problems (retained in Source Health)</label>
        {/* Tabs */}
        <div className="flex gap-1 px-6 pt-3 border-b border-border flex-shrink-0 overflow-x-auto scrollbar-hide">
          {TABS.map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as typeof activeTab)}
              className={`px-3 py-2 text-xs font-medium rounded-t-lg whitespace-nowrap transition-colors ${
                activeTab === tab.id
                  ? "bg-background border border-b-background border-border -mb-px text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {tab.label}
              {tab.id === "logs" && unreadErrorCount > 0 && (
                <span className="ml-1.5 px-1.5 py-0.5 bg-destructive/15 text-destructive rounded-full text-[10px]">
                  {unreadErrorCount}
                </span>
              )}
              {tab.id === "users" && users.length > 0 && (
                <span className="ml-1.5 px-1.5 py-0.5 bg-secondary text-muted-foreground rounded-full text-[10px]">
                  {users.length}
                </span>
              )}
            </button>
          ))}
        </div>

        {/* Content */}
        <SettingsSectionBody>
          {currentLoading ? (
            <div className="flex items-center justify-center h-48">
              <RefreshCw className="w-6 h-6 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <>
              {/* ── LLM Usage ── */}
              {activeTab === "llm" && <LlmUsagePanel />}

              {/* ── Overview ── */}
              {activeTab === "overview" && (
                <div className="space-y-6">
                  <AdminIncidents onInspect={id=>{setActiveTab('logs');setFilterSource('');setFilterLevel('');setFilterUnread(false);setSinceFilter('all');setSearchQuery(id);setExpandedLog(id);}} />
                  <AdminHealthReport />
                  {(stats?.criticalCount ?? 0) > 0 && (
                    <button
                      onClick={() => { setFilterSource(""); setActiveTab("logs"); setSearchQuery(""); }}
                      className="w-full border border-border rounded-xl p-4 flex items-center gap-3 hover:bg-secondary/50 transition-colors text-left"
                    >
                      <AlertTriangle className="w-5 h-5 text-destructive flex-shrink-0" />
                      <div className="flex-1">
                        <div className="text-sm font-semibold">{stats?.criticalCount} historical priority log {stats?.criticalCount === 1 ? "entry" : "entries"} {sinceFilter === "all" ? "across all time" : `in the last ${{ "1h": "hour", "6h": "6 hours", "24h": "24 hours", "7d": "7 days", "30d": "30 days" }[sinceFilter]}`}</div>
                        <div className="text-xs text-muted-foreground mt-0.5">These are historical entries, not a count of unresolved problems. They include user notifications and duplicate records from a failed job. Current admin actions and email status are shown under System incidents.</div>
                      </div>
                    </button>
                  )}
                  <div>
                    <h3 className="text-sm font-semibold mb-3">System Overview</h3>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      {[
                        { label: "Total Users", value: stats?.userCount ?? "—", icon: <Users className="w-4 h-4" />, color: "text-blue-500" },
                        { label: "Total Feeds", value: stats?.feedCount ?? "—", icon: <Rss className="w-4 h-4" />, color: "text-green-500" },
                        { label: "Total Articles", value: stats?.articleCount?.toLocaleString() ?? "—", icon: <FileText className="w-4 h-4" />, color: "text-purple-500" },
                        { label: "Errors (period)", value: totalErrors, icon: <AlertCircle className="w-4 h-4" />, color: "text-destructive" },
                      ].map(stat => (
                        <div key={stat.label} className="bg-secondary/50 rounded-xl p-4">
                          <div className={`${stat.color} mb-2`}>{stat.icon}</div>
                          <div className="text-2xl font-bold font-serif">{stat.value}</div>
                          <div className="text-xs text-muted-foreground mt-0.5">{stat.label}</div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div>
                    <h3 className="text-sm font-semibold mb-3">Errors by Source</h3>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      {[
                        { source: "api", label: "API", icon: <Zap className="w-4 h-4" /> },
                        { source: "cron", label: "Cron Jobs", icon: <Clock className="w-4 h-4" /> },
                        { source: "auth", label: "Auth", icon: <AlertTriangle className="w-4 h-4" /> },
                        { source: "client", label: "Client", icon: <AlertCircle className="w-4 h-4" /> },
                      ].map(item => {
                        const errs = stats?.errorStats?.[item.source]?.error || 0;
                        const warns = stats?.errorStats?.[item.source]?.warning || 0;
                        return (
                          <div
                            key={item.source}
                            className="bg-secondary/50 rounded-xl p-4 cursor-pointer hover:bg-secondary transition-colors"
                            onClick={() => setActiveTab(item.source as typeof activeTab)}
                          >
                            <div className={`${SOURCE_COLORS[item.source] || "text-muted-foreground"} mb-2`}>{item.icon}</div>
                            <div className="text-sm font-medium">{item.label}</div>
                            <div className="flex gap-3 mt-2">
                              {errs > 0 && <span className="text-xs text-destructive font-medium">{errs} error{errs !== 1 ? "s" : ""}</span>}
                              {warns > 0 && <span className="text-xs font-medium opacity-80">{warns} warn{warns !== 1 ? "s" : ""}</span>}
                              {errs === 0 && warns === 0 && (
                                <span className="text-xs text-muted-foreground flex items-center gap-1">
                                  <CheckCircle2 className="w-3 h-3 text-primary" /> Clean
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <h3 className="text-sm font-semibold mb-3">Recent Errors</h3>
                    {logs.filter(l => l.level === "error").slice(0, 10).length === 0 ? (
                      <div className="flex items-center gap-2 text-sm text-muted-foreground bg-secondary/30 rounded-xl p-4">
                        <CheckCircle2 className="w-4 h-4 text-primary" />
                        No errors in the selected period — system looks healthy!
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {logs.filter(l => l.level === "error").slice(0, 10).map(log => (
                          <LogRow
                            key={log.id}
                            log={log}
                            expanded={expandedLog === log.id}
                            onToggle={() => setExpandedLog(expandedLog === log.id ? null : log.id)}
                            onMarkRead={() => markAsRead(log.id)}
                            markingRead={markingRead === log.id}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* ── Log tabs ── */}
              {isLogTab && (
                <div className="space-y-4">
                  <div className="flex flex-wrap gap-2 items-center">
                    <div className="relative flex-1 min-w-48">
                      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
                      <input
                        type="text"
                        placeholder="Search logs..."
                        value={searchQuery}
                        onChange={e => setSearchQuery(e.target.value)}
                        className="w-full pl-8 pr-3 py-2 text-xs bg-secondary rounded-lg outline-none focus:ring-1 focus:ring-primary text-foreground"
                      />
                    </div>
                    <select
                      value={filterLevel}
                      onChange={e => setFilterLevel(e.target.value)}
                      className="text-xs bg-secondary rounded-lg px-2 py-2 outline-none text-foreground cursor-pointer"
                    >
                      <option value="">All levels</option>
                      <option value="error">Error</option>
                      <option value="warn">Warning</option>
                      <option value="info">Info</option>
                    </select>
                    {activeTab === "logs" && (
                      <select
                        value={filterSource}
                        onChange={e => setFilterSource(e.target.value)}
                        className="text-xs bg-secondary rounded-lg px-2 py-2 outline-none text-foreground cursor-pointer"
                      >
                        <option value="">All sources</option>
                        <option value="api">API</option>
                        <option value="cron">Cron</option>
                        <option value="auth">Auth</option>
                        <option value="client">Client</option>
                      </select>
                    )}
                    <button
                      onClick={() => setFilterUnread(v => !v)}
                      className={`flex items-center gap-1.5 px-3 py-2 text-xs rounded-lg transition-colors ${
                        filterUnread
                          ? "bg-primary text-primary-foreground"
                          : "bg-secondary text-muted-foreground hover:text-foreground"
                      }`}
                      title="Show only unread"
                    >
                      <Filter className="w-3.5 h-3.5" /> Unread{unreadCount > 0 && !filterUnread ? ` (${unreadCount})` : ""}
                    </button>
                    {unreadCount > 0 && (
                      <button
                        onClick={markAllAsRead}
                        disabled={markingAllRead}
                        className="flex items-center gap-1.5 px-3 py-2 text-xs bg-secondary rounded-lg hover:bg-secondary/80 transition-colors text-muted-foreground hover:text-foreground disabled:opacity-50"
                        title="Mark all visible as read"
                      >
                        <CheckCheck className={`w-3.5 h-3.5 ${markingAllRead ? "animate-pulse" : ""}`} />
                        Mark all read
                      </button>
                    )}
                    <button
                      onClick={exportLogs}
                      className="flex items-center gap-1.5 px-3 py-2 text-xs bg-secondary rounded-lg hover:bg-secondary/80 transition-colors text-muted-foreground hover:text-foreground"
                    >
                      <Download className="w-3.5 h-3.5" /> Export
                    </button>
                    <span className="text-xs text-muted-foreground ml-auto">{filteredLogs.length} entries</span>
                  </div>

                  {filteredLogs.length === 0 ? (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground bg-secondary/30 rounded-xl p-6">
                      <CheckCircle2 className="w-4 h-4 text-primary flex-shrink-0" />
                      No logs found for the selected filters and time range.
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {filteredLogs.map(log => (
                        <LogRow
                          key={log.id}
                          log={log}
                          expanded={expandedLog === log.id}
                          onToggle={() => setExpandedLog(expandedLog === log.id ? null : log.id)}
                          onMarkRead={() => markAsRead(log.id)}
                          markingRead={markingRead === log.id}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* ── Users tab ── */}
              {activeTab === "users" && (
                <div className="space-y-4">
                  {manualApproval && (
                    <form onSubmit={approveSignup} className="flex flex-wrap items-end gap-2">
                      <label className="flex flex-col gap-1 text-xs">
                        Pending signup email
                        <input type="email" required value={approvalEmail} onChange={e => setApprovalEmail(e.target.value)}
                          className="rounded-lg bg-secondary px-3 py-2" />
                      </label>
                      <button type="submit" disabled={approving || !approvalEmail.trim()}
                        className="rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground disabled:opacity-50">
                        {approving ? "Approving…" : "Approve signup"}
                      </button>
                    </form>
                  )}
                  {/* Summary bar */}
                  <div className="grid grid-cols-3 gap-3">
                    {[
                      { label: "Total Users", value: users.length, icon: <Users className="w-4 h-4" />, color: "text-blue-500" },
                      { label: "Admins", value: users.filter(u => u.roles.includes("admin")).length, icon: <ShieldCheck className="w-4 h-4" />, color: "text-orange-500" },
                      { label: "Active (30d)", value: users.filter(u => u.last_sign_in_at && Date.now() - new Date(u.last_sign_in_at).getTime() < 30 * 24 * 60 * 60 * 1000).length, icon: <Activity className="w-4 h-4" />, color: "text-green-500" },
                    ].map(s => (
                      <div key={s.label} className="bg-secondary/50 rounded-xl p-4">
                        <div className={`${s.color} mb-2`}>{s.icon}</div>
                        <div className="text-2xl font-bold font-serif">{s.value}</div>
                        <div className="text-xs text-muted-foreground mt-0.5">{s.label}</div>
                      </div>
                    ))}
                  </div>

                  {/* Search + export */}
                  <div className="flex gap-2 items-center">
                    <div className="relative flex-1">
                      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
                      <input
                        type="text"
                        placeholder="Search by email, name or ID…"
                        value={userSearch}
                        onChange={e => setUserSearch(e.target.value)}
                        className="w-full pl-8 pr-3 py-2 text-xs bg-secondary rounded-lg outline-none focus:ring-1 focus:ring-primary text-foreground"
                      />
                    </div>
                    <button
                      onClick={exportUsers}
                      className="flex items-center gap-1.5 px-3 py-2 text-xs bg-secondary rounded-lg hover:bg-secondary/80 transition-colors text-muted-foreground hover:text-foreground"
                    >
                      <Download className="w-3.5 h-3.5" /> Export
                    </button>
                    <span className="text-xs text-muted-foreground">{filteredUsers.length} users</span>
                  </div>

                  {/* Table */}
                  <div className="rounded-xl border border-border overflow-hidden">
                    <div className="grid grid-cols-[1fr_80px_80px_120px_100px] text-[10px] font-semibold uppercase tracking-wider text-muted-foreground bg-secondary/40 px-4 py-2.5 border-b border-border gap-3">
                      <span>User</span>
                      <span className="text-right">Feeds</span>
                      <span className="text-right">Articles</span>
                      <span>Last Login</span>
                      <span>Joined</span>
                    </div>
                    <div className="divide-y divide-border">
                      {filteredUsers.length === 0 ? (
                        <div className="px-4 py-8 text-center text-sm text-muted-foreground">No users found</div>
                      ) : (
                        filteredUsers.map(u => (
                          <div key={u.id} className="grid grid-cols-[1fr_80px_80px_120px_100px] px-4 py-3 gap-3 items-center hover:bg-secondary/30 transition-colors">
                            {/* User info */}
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-xs font-medium text-foreground truncate">{u.email}</span>
                                {u.roles.includes("admin") && (
                                   <span className="flex-shrink-0 flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded-full bg-primary/15 text-primary font-medium">
                                    <ShieldCheck className="w-2.5 h-2.5" /> admin
                                   </span>
                                )}
                                {u.banned && (
                                  <span className="flex-shrink-0 text-[10px] px-1.5 py-0.5 rounded-full bg-destructive/15 text-destructive font-medium">banned</span>
                                )}
                                {!u.banned && !u.approved && (
                                  <span className="flex-shrink-0 text-[10px] px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 font-medium">pending approval · no access</span>
                                )}
                              </div>
                              {u.display_name && (
                                <p className="text-[10px] text-muted-foreground mt-0.5 truncate">{u.display_name}</p>
                              )}
                              <p className="text-[10px] text-muted-foreground/60 font-mono mt-0.5 truncate">{u.id.slice(0, 8)}…</p>
                            </div>
                            {/* Feeds */}
                            <div className="text-right">
                              <span className="text-xs font-medium text-foreground">{u.feed_count}</span>
                            </div>
                            {/* Articles */}
                            <div className="text-right">
                              <span className="text-xs font-medium text-foreground">{u.article_count.toLocaleString()}</span>
                            </div>
                            {/* Last login */}
                            <div>
                              {u.last_sign_in_at ? (
                                <span className="text-[11px] text-muted-foreground">{timeAgoShort(u.last_sign_in_at)}</span>
                              ) : (
                                <span className="text-[11px] text-muted-foreground/50">Never</span>
                              )}
                            </div>
                            {/* Joined */}
                            <div>
                              <span className="text-[11px] text-muted-foreground">{formatDate(u.created_at,timeZone)}</span>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </SettingsSectionBody>
      </div>
    </div></Modal>
  );
}

function LogRow({
  log,
  expanded,
  onToggle,
  onMarkRead,
  markingRead,
}: {
  log: ErrorLog;
  expanded: boolean;
  onToggle: () => void;
  onMarkRead: () => void;
  markingRead: boolean;
}) {
  const levelCfg = LEVEL_CONFIG[log.level] || LEVEL_CONFIG.info;
  const hasDetails = log.details && Object.keys(log.details).length > 0;

  return (
    <div className={`rounded-lg border overflow-hidden transition-colors ${log.is_critical ? "border-destructive/50 bg-destructive/5" : log.is_read ? "border-border opacity-60" : "border-border"}`}>
      <div className="flex items-start gap-3 px-3 py-2.5">
        <button
          onClick={onToggle}
          className="flex-1 flex items-start gap-3 hover:bg-secondary/50 transition-colors text-left min-w-0 rounded-md -m-1 p-1"
        >
          <span className={`mt-0.5 flex-shrink-0 ${levelCfg.color}`}>{levelCfg.icon}</span>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              {log.is_critical && (
                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-destructive text-destructive-foreground uppercase tracking-wide">
                  {log.function_name==='admin-action-notification'?'Incident notice':'Priority record'}
                </span>
              )}
              <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded-md ${levelCfg.bg} ${levelCfg.color}`}>
                {log.level}
              </span>
              <span className={`text-[10px] font-medium ${SOURCE_COLORS[log.source] || "text-muted-foreground"}`}>
                {log.source}
              </span>
              {log.function_name && (
                <span className="text-[10px] text-muted-foreground font-mono bg-secondary px-1.5 py-0.5 rounded">
                  {log.function_name}
                </span>
              )}
              {!log.is_read && (
                <span className="w-1.5 h-1.5 rounded-full bg-primary flex-shrink-0" title="Unread" />
              )}
              <span className="text-[10px] text-muted-foreground ml-auto flex-shrink-0">
                {timeAgoShort(log.created_at)}
              </span>
            </div>
            <p className="text-xs text-foreground mt-1 line-clamp-2">{log.message}</p>
            {log.user_id && (
              <p className="text-[10px] text-muted-foreground mt-0.5 font-mono">user: {log.user_id.slice(0, 8)}…</p>
            )}
          </div>
          {hasDetails && (
            <span className="flex-shrink-0 mt-1 text-muted-foreground">
              {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            </span>
          )}
        </button>

        {/* Mark as read button */}
        {!log.is_read && (
          <button
            onClick={e => { e.stopPropagation(); onMarkRead(); }}
            disabled={markingRead}
            className="flex-shrink-0 mt-0.5 p-1 rounded hover:bg-secondary transition-colors text-muted-foreground hover:text-foreground disabled:opacity-40"
            title="Mark as read"
          >
            <Check className={`w-3.5 h-3.5 ${markingRead ? "animate-pulse" : ""}`} />
          </button>
        )}
      </div>
      {expanded && hasDetails && (
        <div className="px-3 pb-3 pt-0">
          <pre className="text-[10px] bg-secondary/60 rounded-lg p-3 overflow-x-auto text-muted-foreground whitespace-pre-wrap break-all">
            {JSON.stringify(log.details, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}
