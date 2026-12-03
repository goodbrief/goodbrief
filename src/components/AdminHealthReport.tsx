import { errorMessage } from "@/lib/errorMessage";
import { useState } from 'react';
import { http } from '@/lib/http';
import { Button } from '@/components/ui/button';
export default function AdminHealthReport() {
 const [report,setReport]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[copied,setCopied]=useState(false);
 async function load(){setBusy(true);setError('');setCopied(false);try{const r=await http.get<{text:string}>('/api/admin/housekeeping-report');setReport(r.text);}catch(e: unknown){setError(errorMessage(e)||'Report unavailable');}finally{setBusy(false);}}
 return <section className="border border-border rounded-xl p-4 space-y-3">
  <div className="flex flex-wrap justify-between gap-3"><div><h3 className="font-semibold">System review</h3><p className="text-sm text-muted-foreground">Generate statistics and a maintenance briefing whenever needed. Admin emails are reserved for actionable system incidents; source problems stay in Source Health. Security alerts arrive separately from Google.</p></div><Button size="sm" variant="outline" disabled={busy} onClick={()=>void load()}>{busy?'Preparing…':report?'Refresh report':'Preview now'}</Button></div>
  {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
  {report&&<><label className="text-sm block" htmlFor="admin-review-text">Copy-ready troubleshooting brief</label><textarea id="admin-review-text" readOnly value={report} rows={16} className="w-full rounded-lg border border-border bg-background p-3 text-xs font-mono"/><Button size="sm" onClick={async()=>{try{await navigator.clipboard.writeText(report);setCopied(true);}catch{setError('Clipboard unavailable. Select and copy the report text above.');}}}>{copied?'Copied':'Copy briefing'}</Button><p className="text-xs text-muted-foreground">No credentials, private article content, raw provider responses or signed URLs are included. Candidates require investigation; repeated errors are not proof a fault is still permanent.</p></>}
 </section>;
}
