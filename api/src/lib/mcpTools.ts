import { classifiedsTools, classifiedsTool, executeClassifieds } from "../adapterEngine/classifieds/mcp.js";
import { discoverSettingsAliases, settingsHandler, settingReads, executeSettingsRead } from "./mcpSettingsTools.js";
import type { AuthoringService } from "../adapterEngine/authoring/service.js";
import { authoringTools } from "../adapterEngine/authoring/mcp.js";
import { adapterRecordTools, executeAdapterRecordTool, recordReadScope } from "../adapterEngine/mcpRecords.js";
import type { AdapterRecordService } from "../adapterEngine/recordService.js";
import type { McpWritePermission } from "./mcpAuth.js";
import { executeMcpWriteTool, writeToolDefinitions } from "./mcpWriteTools.js";
import { executeReadTool, readToolDefinitions } from "./mcpReadTools.js";
import { healthWriteTools, executeHealthWrite } from './mcpHealthTools.js';
import {controlWriteTools,controlAllowed,executeControl} from './mcpControlTools.js';
import { executeRecapTool, isRecapTool, missingRecapWritePermission, recapReadTools, recapWriteTools } from "./mcpRecapTools.js";
import { withUntrustedDescription } from "./mcpUntrustedContent.js";
export { parseGoodBriefUri } from "./mcpReadTools.js";

export type ToolDefinition = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, boolean>;
  _meta?: Record<string, unknown>;
};

export function listMcpTools(scopes: Set<string>, writePermissions: Set<string> = new Set(), records?: AdapterRecordService, authoring?: AuthoringService): ToolDefinition[] {
  return [
    ...(scopes.has("settings:read") ? settingReads : []),
    ...readToolDefinitions
      .filter(tool => tool.scopes.some(scope => scopes.has(scope))
        && (tool.name !== "list_story_articles" || scopes.has("articles:read")))
      .map(({ scopes: _scopes, ...tool }) => tool),
    ...recapReadTools
      .filter(tool => tool.scopes.every(scope => scopes.has(scope)))
      .map(({ scopes: _scopes, ...tool }) => tool),
    ...[...writeToolDefinitions,...healthWriteTools,...controlWriteTools,...recapWriteTools]
      .filter(tool => writePermissions.has(tool.permission)
        && (!controlWriteTools.some(t=>t.name===tool.name)||controlAllowed(tool.name,writePermissions))
        && (!isRecapTool(tool.name) || !missingRecapWritePermission(tool.name, writePermissions))
        && (tool.name!=='run_story' || writePermissions.has('ai_actions'))
        && (!writeToolDefinitions.some(t=>t.name===tool.name && t.annotations.destructiveHint) || writePermissions.has("destructive")))
      .map(({ permission: _permission, ...tool }) => tool),
    ...(scopes.has("articles:read") ? classifiedsTools.filter(tool => tool.annotations.readOnlyHint || writePermissions.has("sources")) : []),
    ...(authoring && scopes.has("articles:read") && writePermissions.has("sources") ? authoringTools : []),
    ...(records && scopes.has(recordReadScope) ? adapterRecordTools : []),
  ].map(withUntrustedDescription).flatMap(discoverSettingsAliases);
}

export function toolWritePermission(name: string, authoring?: AuthoringService): McpWritePermission | null {
  name = settingsHandler(name);
  const classifieds = classifiedsTool(name);
  if (classifieds) return classifieds.annotations.readOnlyHint ? null : "sources";
  if (authoring && authoringTools.some(tool => tool.name === name)) return "sources";
  return [...writeToolDefinitions,...healthWriteTools,...controlWriteTools,...recapWriteTools].find(tool => tool.name === name)?.permission || null;
}

export async function executeMcpTool(
  userId: string,
  scopes: Set<string>,
  name: string,
  args: Record<string, unknown> = {},
  writePermissions: Set<string> = new Set(),
  records?: AdapterRecordService,
  authoring?: AuthoringService,
  clientId?: string,
): Promise<unknown> {
  name = settingsHandler(name);
  const classifieds = classifiedsTool(name);
  if (classifieds) return executeClassifieds(classifieds, userId, scopes, writePermissions, args);
  if (isRecapTool(name)) return executeRecapTool(userId, scopes, writePermissions, name, args, clientId);
  if (authoring && authoringTools.some(tool => tool.name === name)) {
    const { executeAuthoringTool } = await import("../adapterEngine/authoring/service.js");
    return executeAuthoringTool(authoring, userId, scopes, writePermissions, name, args);
  }
  if (records && adapterRecordTools.some(tool => tool.name === name)) {
    return executeAdapterRecordTool(records, userId, scopes, name, args);
  }
  if(name==="import_agent_news_attachment")throw new Error("attachment is not supported: Native URL import was retired. Use upload_agent_news_attachment up to 128 KiB or signed HTTP PUT up to 100 MiB; no client-specific file hosts are accepted.");
  if (settingReads.some(tool => tool.name === name)) return executeSettingsRead(userId,name,args,scopes);
  const permission = toolWritePermission(name);
  if (permission) {
    if((name==='run_story' || (['create_story','update_story'].includes(name) && args.auto_enrich_schedule!=null)) && !writePermissions.has('ai_actions'))throw new Error('Missing write permission: ai_actions');
    if (!writePermissions.has(permission)) throw new Error(`Missing write permission: ${permission}`);
    if(controlWriteTools.some(t=>t.name===name))return executeControl(userId,name,args,writePermissions);
    if(healthWriteTools.some(t=>t.name===name))return executeHealthWrite(userId,name,args,writePermissions);
    if (writeToolDefinitions.find(tool => tool.name === name)?.annotations.destructiveHint && !writePermissions.has("destructive")) {
      throw new Error("Missing write permission: destructive (enable Permanent deletion separately in GoodBrief Settings)");
    }
    if (["complete_agent_news_attachment","complete_article_attachment"].includes(name) && args.run_ocr === true && !writePermissions.has("ai_actions")) {
      throw new Error("Missing write permission: ai_actions (required for attachment OCR)");
    }
    return executeMcpWriteTool(userId, name, args);
  }
  return executeReadTool(userId, scopes, name, args);
}
