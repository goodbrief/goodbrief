import { BookOpen, Rss, Sparkles, TrendingUp } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import type { McpWritePermission } from "@/lib/mcpApi";

export const MCP_EDITING_RIGHTS: Array<{id:McpWritePermission;label:string;description:string;icon:typeof Rss;warning?:string}> = [
  {id:"delivery",label:"Deliver Agent News",icon:Rss,description:"Append reports and private attachments to your Agent News channels. No editing or deletion. Attachment OCR also requires AI processing."},
  {id:"sources",label:"Sources",icon:Rss,description:"Create, edit and pause sources, including Agent News channels; sync feeds and manage Source Health cleanup and email cadence.",warning:"Syncing can use paid providers. Retrying failed AI processing additionally needs AI processing permission. Permanent removal requires the separate deletion permission."},
  {id:"library",label:"Library",icon:BookOpen,description:"Save, edit and organize articles, tags, notes and private attachments. Permanent removal requires the separate deletion permission."},
  {id:"settings",label:"Personal settings",icon:BookOpen,description:"Change models, prompts, recap delivery, schedules and audio preferences. Never API keys, access permissions or admin settings. AI-related changes additionally require AI processing.",warning:"Off by default. Schedule and model changes can affect future provider charges."},
  {id:"stories",label:"Stories & metrics",icon:TrendingUp,description:"Create and edit story briefs, source policies, schedules, publication controls, charts, links and metric values. Creating or changing schedules also requires AI processing. Editing or resuming an existing scheduled story affects future paid runs. Permanent removal requires the separate deletion permission."},
  {id:"ai_actions",label:"AI processing",icon:Sparkles,description:"Run story checks, generate recaps and audio, process publications and episodes, request attachment OCR, and change AI settings or schedules when the corresponding editing category is also enabled.",warning:"This can incur provider charges."},
  {id:"destructive",label:"Permanent deletion",icon:BookOpen,description:"Additionally allow permanent deletion within enabled Sources, Library and Stories categories. Off by default, including for existing connections.",warning:"An agent can supply its own confirmation flag. This is not an interactive human approval; leave off for unattended research and delivery."},
];

export default function McpPermissionControls({permissions,available,disabled,onChange,clientName}:{
  permissions:McpWritePermission[];available?:McpWritePermission[];disabled?:boolean;
  onChange:(permission:McpWritePermission,enabled:boolean)=>void;clientName:string;
}) {
  return <div className="divide-y divide-border/70">{MCP_EDITING_RIGHTS.filter(right=>!available||available.includes(right.id)).map(right=>{
    const Icon=right.icon,checked=permissions.includes(right.id);
    return <div key={right.id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
      <Icon className={`w-4 h-4 flex-shrink-0 ${checked?"text-primary":"text-muted-foreground"}`} />
      <div className="min-w-0 flex-1"><p className="text-sm font-medium">{right.label}</p>
        <p className="text-xs text-muted-foreground leading-relaxed">{right.description}{right.warning&&<span className="text-amber-700 dark:text-amber-400"> {right.warning}</span>}</p>
      </div>
      <Switch checked={checked} disabled={disabled} onCheckedChange={enabled=>onChange(right.id,enabled)} aria-label={`${right.label} editing for ${clientName}`} />
    </div>;
  })}</div>;
}
