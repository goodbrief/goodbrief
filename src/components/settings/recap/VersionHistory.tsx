import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { recapApi, type Revision, type RecapModule } from "@/lib/recapModulesApi";

function revisionVersion(snapshot: unknown) {
  if (snapshot && typeof snapshot === "object" && "version" in snapshot && typeof snapshot.version === "number") {
    return snapshot.version;
  }
  return null;
}

export default function VersionHistory({ editionId, modules, onRestore }: { editionId?: string; modules: RecapModule[]; onRestore: (id: string) => void }) {
  const [rows, setRows] = useState<Revision[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [next, setNext] = useState<string | null>(null);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setPending(true);
    setError(false);
    recapApi.revisions(editionId, cursor).then(page => {
      if (!active) return;
      setRows(old => cursor ? [...old, ...page.revisions] : page.revisions);
      setNext(page.next_cursor ?? null);
    }).catch(() => { if (active) setError(true); }).finally(() => { if (active) setPending(false); });
    return () => { active = false; };
  }, [editionId, cursor, retry]);
  return <section className="space-y-2 border-t pt-4"><h3 className="font-semibold">Version history</h3>
    {rows.length > 0 && <ol className="divide-y">{rows.map(row => {
      const title = !editionId ? "Dictionary" : modules.find(m => m.id === row.module_id)?.title;
      const before = revisionVersion(row.before);
      const after = revisionVersion(row.after);
      const action = row.action.replace(/_/g, " ");
      return <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
        <div><p>{title ?? (row.module_id ? "Section" : "Edition")} · {action}</p>
          {(before !== null || after !== null) && <p className="text-xs">Version {before ?? after}{before !== null && after !== null && ` → ${after}`}</p>}
          <time className="text-xs text-muted-foreground" dateTime={row.created_at}>{new Date(row.created_at).toLocaleString()}</time></div>
        <AlertDialog><AlertDialogTrigger asChild><Button variant="outline" size="sm">Roll back</Button></AlertDialogTrigger>
          <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Roll back this change?</AlertDialogTitle>
            <AlertDialogDescription>Restore the state before this change to {title ?? (row.module_id ? "the section" : "the edition")}. This creates a new revision.</AlertDialogDescription></AlertDialogHeader>
            <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={() => onRestore(row.id)}>Confirm rollback</AlertDialogAction></AlertDialogFooter>
          </AlertDialogContent></AlertDialog>
      </li>;
    })}</ol>}
    {pending && <p role="status">Loading revisions…</p>}
    {error && <div role="alert">Could not load revisions. <Button size="sm" variant="outline" onClick={() => setRetry(r => r + 1)}>Retry history</Button></div>}
    {!pending && !error && !rows.length && <p className="text-sm text-muted-foreground">No revisions yet.</p>}
    {next && !pending && !error && <Button variant="outline" onClick={() => setCursor(next)}>Earlier revisions</Button>}
  </section>;
}
