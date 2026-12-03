import { http } from "@/lib/http";

export type McpConnection = {
  id: string;
  client_name: string;
  scope: string;
  created_at: string;
  last_used_at: string | null;
  refresh_expires_at: string;
  write_permissions: McpWritePermission[];
};

export type McpWritePermission = "sources" | "library" | "stories" | "ai_actions" | "delivery" | "settings" | "destructive";

export type McpStatus = {
  enabled: boolean;
  endpoint: string;
  scopes: string[];
  write_permissions: McpWritePermission[];
  connections: McpConnection[];
  usage: { calls_30d: number; last_call_at: string | null };
};

export type McpAuthorizationRequest = {
  request_id: string;
  client_name: string;
  scopes: string[];
  expires_at: string;
  available_write_permissions: McpWritePermission[];
  available_settings_read?: boolean;
};

export const fetchMcpStatus = () => http.get<McpStatus>("/api/mcp/status");
export const setMcpEnabled = (enabled: boolean) => http.post<{ enabled: boolean }>("/api/mcp/settings", { enabled });
export const revokeMcpConnection = (id: string) => http.post<{ revoked: boolean }>(`/api/mcp/connections/${encodeURIComponent(id)}/revoke`);
export const setMcpConnectionPermissions = (id: string, permissions?: McpWritePermission[], settingsRead?: boolean) =>
  http.post<{ id: string; scope: string; write_permissions: McpWritePermission[] }>(`/api/mcp/connections/${encodeURIComponent(id)}/permissions`, { permissions, ...(settingsRead === undefined ? {} : { settings_read: settingsRead }) });
export const fetchMcpAuthorization = (id: string) => http.get<McpAuthorizationRequest>(`/api/mcp/authorize/${encodeURIComponent(id)}`);
export const answerMcpAuthorization = (id: string, approved: boolean, permissions: McpWritePermission[] = [], settingsRead?: boolean) => http.post<{ redirect_url: string }>(`/api/mcp/authorize/${encodeURIComponent(id)}`, { approved, permissions: approved ? permissions : [], ...(settingsRead === undefined ? {} : { settings_read: approved && settingsRead }) });
