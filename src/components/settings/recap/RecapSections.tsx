import { http } from "@/lib/http";
import { assertDigestRunSucceeded, digestRunIsPending, type DigestRunResponse } from "@/lib/api";
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { recapApi, type Edition, type EditionDraft, type EditionInput, type EditionPreview, type ModuleInput, type ModuleTypeInfo, type RecapModule } from "@/lib/recapModulesApi";
import type { Feed } from "@/types/rss";
import SettingsSectionHeader from "../SettingsSectionHeader";
import SettingsSectionBody from "../SettingsSectionBody";
import { Field, Toggle } from "./Fields";
import { DictionaryEditor } from "./AudioFields";
import EditionEditor from "./EditionEditor";
import ModuleEditor, { CustomRules } from "./ModuleEditor";
import Preview from "./Preview";
import VersionHistory from "./VersionHistory";
import { changedFields } from "@/lib/changedFields";
import { editionInput, initialModule, moduleChoices, moduleInput, typeLabel } from "./moduleDraft";

type Editor = {type:"dictionary"; initial:Awaited<ReturnType<typeof recapApi.dictionary>>} | { type: "edition" | "new-edition" } | { type: "module"; row?: RecapModule; initial: ModuleInput };
const selectStyle = "min-h-10 w-full rounded-md border bg-background px-3 text-sm";

export default function RecapSections({ feeds, onBack, onClose, mode = "all", focusEdition = "", onEditionChange }: { focusEdition?: string; mode?: "editions" | "sections" | "all"; onEditionChange?: () => void; feeds: Feed[]; onBack: () => void; onClose: () => void }) {
  const [catalog, setCatalog] = useState<ModuleTypeInfo[]>([]);
  const [editions, setEditions] = useState<Edition[] | null>(null);
  const [selection, setSelection] = useState(focusEdition);
  const [modules, setModules] = useState<RecapModule[] | null>(null);
  const [choice, setChoice] = useState(0);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [preview, setPreview] = useState<EditionPreview | null>(null);
  const [history, setHistory] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const selected = editions?.find(e => e.key === selection) ?? editions?.[0];
  const editionId = selected?.id;
  useEffect(() => {
    if (focusEdition && editions?.some(row => row.key === focusEdition)) {
      setSelection(focusEdition); setEditor({type:"edition"});
    }
  },[focusEdition,editions]);
  const choices = moduleChoices(catalog);
  const registry = catalog.flatMap(type => type.registry ?? []);
  useEffect(() => {
    let current = true;
    Promise.all([recapApi.editions(), recapApi.types()]).then(([rows, types]) => {
      if (current) { setEditions(rows); setCatalog(types); }
    }).catch(() => { if (current) setError("Could not load editions and section types."); });
    return () => { current = false; };
  }, [generation]);
  useEffect(() => {
    let current = true;
    if (editionId) recapApi.modules(editionId).then(rows => {
      if (current) setModules(rows.slice().sort((a, b) => a.position - b.position));
    }).catch(() => { if (current) setError("Could not load sections."); });
    return () => { current = false; };
  }, [editionId, generation]);

  function reload() {
    setEditor(null); setError(""); setPreview(null); setModules(null); setEditions(null);
    setGeneration(v => v + 1);
  }
  function edit(next: Editor | null) {
    setEditor(next); setPreview(null); setError(""); setStatus(""); setHistory(false);
  }
  async function run(work: () => Promise<unknown>, message?: string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true); setError(""); setStatus(""); setPreview(null);
    try {
      await work();
      if (message) { setStatus(message); reload(); }
    } catch (err) {
      const code = err && typeof err === "object" && "status" in err ? err.status : null;
      if (code === 409) setError("This edition changed elsewhere. Reload the saved version before editing again.");
      else if (code === 400 || code === 422) setError(err instanceof Error ? err.message : "Check the section settings and try again.");
      else setError(message ? "The change could not be confirmed. Reload to check the saved version." : "Could not preview the edition. Try again.");
    } finally { lock.current = false; setBusy(false); }
  }
  function showPreview(draft?: EditionDraft) {
    if (editionId) void run(async () => setPreview(await recapApi.preview(editionId, draft)));
  }
  function previewDraft(edition: EditionInput, draft?: ModuleInput, editingId?: string) {
    if (!modules) return;
    const rows = modules.map((m, i) => ({ ...(m.id === editingId && draft ? draft : moduleInput(m)), position: i }));
    if (draft && !editingId) rows.push({ ...draft, position: rows.length });
    showPreview({ edition, modules: rows });
  }
  function move(i: number, offset: number) {
    if (!modules || !editionId) return;
    const ids = modules.map(m => m.id);
    [ids[i], ids[i + offset]] = [ids[i + offset], ids[i]];
    void run(() => recapApi.reorder(editionId, ids), "Section order saved.");
  }
  const loading = editions === null || (!!editionId && modules === null);
  return <>
    <SettingsSectionHeader title="Recap sections" onBack={onBack} onClose={onClose} />
    <SettingsSectionBody><fieldset disabled={busy} className="mx-auto grid w-full min-w-0 max-w-3xl gap-5">
      {error && <div role="alert" className="space-y-2 rounded-md border border-destructive/50 p-3 text-sm"><p>{error}</p>
        <Button size="sm" variant="outline" onClick={reload}>{editor ? "Discard draft and reload" : "Reload saved settings"}</Button></div>}
      {status && <p role="status" className="text-sm">{status}</p>}
      {editions && <div className="flex flex-wrap items-end gap-3">
        {!!editions.length && <div className="min-w-0 flex-1"><Field label="Edition"><select className={selectStyle} value={selected?.key ?? ""} disabled={!!editor}
          onChange={e => { setSelection(e.target.value); setModules(null); edit(null); }}>
          {editions.map(e => <option key={e.id} value={e.key}>{e.label}{e.enabled ? "" : " (paused)"}</option>)}
        </select></Field></div>}
        {!editor && mode !== "sections" && <Button variant="outline" disabled={editions.length >= 30} onClick={() => edit({ type: "new-edition" })}>New edition</Button>}
      </div>}
      {loading && !error && <p role="status" className="text-sm">Loading recap settings…</p>}
      {editions?.length === 0 && !editor && <p className="text-sm">No editions yet.</p>}
      {editor?.type === "new-edition" && <EditionEditor onCancel={() => edit(null)} onSave={input =>
        void run(async () => { await recapApi.createEdition(input); setSelection(input.key); onEditionChange?.(); }, "Edition created.")} />}
      {selected && modules && editor?.type !== "new-edition" && <>
        {!editor && <div className="flex flex-wrap gap-2">
          {mode !== "sections" && <Button variant="outline" onClick={() => edit({ type: "edition" })}>Edit edition</Button>}
          {mode !== "sections" && <Button variant="outline" onClick={() => void run(async () => {
            const result = await http.post<DigestRunResponse>("/api/digests/generate", {digestType: selected.key, force: true});
            if (digestRunIsPending(result)) setStatus("Test recap queued.");
            else { assertDigestRunSucceeded(result); setStatus("Test recap generated."); }
          })}>Generate test recap</Button>}
          {mode !== "sections" && <Button variant="outline" onClick={()=>void run(async()=>edit({type:"dictionary",initial:await recapApi.dictionary()}))}>Pronunciation dictionary</Button>}
          <Button variant="outline" onClick={() => showPreview()}>Preview</Button>
          <Button variant="outline" aria-expanded={history} onClick={() => setHistory(!history)}>Version history</Button>
        </div>}
        {editor?.type === "dictionary" && <>
          <DictionaryEditor
            key={editor.initial.version}
            initial={editor.initial}
            save={(entries) => void run(() => recapApi.updateDictionary(entries, editor.initial.version), "Dictionary saved.")}
            restore={(id) => void run(() => recapApi.rollback(id), "Dictionary restored.")}
          />
          <Button variant="ghost" className="justify-self-start" onClick={() => edit(null)}>Cancel</Button>
        </>}
        {editor?.type === "edition" && <EditionEditor initial={editionInput(selected)} onCancel={() => edit(null)} onEdit={() => setPreview(null)}
          onPreview={v => previewDraft(v)} onSave={v => void run(async () => {
            await recapApi.updateEdition(selected, changedFields(editionInput(selected), v)); setSelection(v.key);
          }, "Edition saved.")} />}
        {!editor && mode !== "editions" && <section className="min-w-0 space-y-3">{mode === "all" && <h3 className="font-semibold">Sections</h3>}
          {!modules.length && <p className="text-sm text-muted-foreground">This edition has no sections.</p>}
          <ol aria-label="Ordered sections" className="divide-y border-y">{modules.map((m, i) =>
            <li key={m.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
              <div className="min-w-0 flex-1 basis-44">
                <button className="max-w-full break-words text-left text-sm font-medium text-primary underline-offset-4 hover:underline"
                  aria-label={'Edit ' + m.title} onClick={() => edit({ type: "module", row: m, initial: moduleInput(m) })}>{m.emoji} {m.title}</button>
                {m.kind === "custom" ? <><CustomRules module={m} registry={registry} />
                  <p className="text-xs text-muted-foreground">Section version {m.version} · Last changed <time dateTime={m.updated_at}>{new Date(m.updated_at).toLocaleString()}</time></p></> : <p className="text-xs text-muted-foreground">{typeLabel(m)} · {m.placement.replace(/_/g, " ")}</p>}
              </div>
              <div className="flex items-center gap-1"><Toggle label="Enabled" ariaLabel={'Enable ' + m.title} checked={m.enabled} onChange={enabled =>
                void run(() => recapApi.updateModule(m, { enabled }), "Section updated.")} />
                <Button size="icon" variant="ghost" aria-label={'Move ' + m.title + ' up'} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></Button>
                <Button size="icon" variant="ghost" aria-label={'Move ' + m.title + ' down'} disabled={i === modules.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Button>
              </div>
            </li>)}</ol>
          {choices.length > 0 && <div className="flex flex-wrap items-end gap-2"><div className="min-w-0 flex-1"><Field label="Section type">
            <select className={selectStyle} value={choice} onChange={e => setChoice(Number(e.target.value))}>
              {choices.map((c, i) => <option key={typeLabel(c)} value={i}>{typeLabel(c)}</option>)}</select></Field></div>
            <Button disabled={modules.length >= 40} onClick={() => edit({ type: "module", initial: initialModule(choices[choice]) })}>Add section</Button>
          </div>}
        </section>}
        {editor?.type === "module" && <ModuleEditor initial={editor.initial} registry={registry} feeds={feeds} onCancel={() => edit(null)} onEdit={() => setPreview(null)}
          onPreview={draft => previewDraft(editionInput(selected), draft, editor.row?.id)}
          onSave={draft => void run(() => editor.row ? recapApi.updateModule(editor.row, changedFields(moduleInput(editor.row), draft)) : recapApi.createModule(selected.id, draft), "Section saved.")} />}
        {preview && <Preview preview={preview} />}
        {history && !editor && <VersionHistory key={generation} editionId={selected.id} modules={modules} onRestore={id =>
          void run(() => recapApi.rollback(id), "Revision rolled back.")} />}
      </>}
    </fieldset></SettingsSectionBody>
  </>;
}
