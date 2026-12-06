import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { deleteFeed, patchExtractionConfig } from "@/lib/api";
import { createClassifieds, listClassifieds, type ClassifiedsSource } from "@/lib/classifiedsApi";
import { errorMessage } from "@/lib/errorMessage";
import type { Feed } from "@/types/rss";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Form } from "../ui/form";
import { Input } from "../ui/input";
import SettingsLink from "../settings/SettingsLink";
import SettingsSectionBody from "../settings/SettingsSectionBody";
import { OptionSelect } from "../ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";
import SourceAddress from "../SourceAddress";
import ClassifiedsSetup from "./ClassifiedsSetup";

const manage = { panel: "sources", sub: "manage", kind: "classifieds" } as const;
const statuses = { needs_setup: "Needs setup", shadow: "Shadow", active: "Active", paused: "Paused" };
const count = (source: ClassifiedsSource) => source.record_count + (Number(source.record_count) === 1 ? " record" : " records");

function CreateSource({ onCreated }: { onCreated: (source: ClassifiedsSource) => void }) {
  const form = useForm<{ title: string; category: string; kind: "email" | "crawl"; url: string }>({ defaultValues: { kind: "email" } });
  const [error, setError] = useState("");
  const submit = form.handleSubmit(async ({ title, category, kind, url }) => {
    setError("");
    try { onCreated(await createClassifieds({ title: title.trim(), category: category.trim() || undefined, kind,
      ...(kind === "crawl" && { url: url.trim() }) })); }
    catch (err) { setError(errorMessage(err) || "The request failed."); }
  });
  return <Form {...form}><form onSubmit={submit} className="max-w-lg space-y-3 text-sm">
    <h2 className="font-sans text-sm font-medium">Create classifieds source</h2>
    <label className="block">Title<Input required maxLength={200} {...form.register("title")} /></label>
    <label className="block">Category<Input maxLength={120} {...form.register("category")} /></label>
    <label className="block">Source type
      <OptionSelect label="Source type" value={form.watch("kind")} choices={[["email", "Email"], ["crawl", "Crawl"]]}
        onChange={value => form.setValue("kind", value === "crawl" ? "crawl" : "email")} />
    </label>
    {form.watch("kind") === "crawl" && <label className="block">Source URL<Input type="url" required pattern="https://.+" maxLength={4000} {...form.register("url")} /></label>}
    {error && <p role="alert">{error}</p>}
    <Button type="submit" size="sm" disabled={form.formState.isSubmitting}>Create source</Button>
  </form></Form>;
}

export default function ClassifiedsManager({ feeds, onChange }: { feeds: Feed[]; onChange: () => void }) {
  const { search, hash, key } = useLocation();
  const currentPage = useRef(key);
  useEffect(() => { currentPage.current = key; return () => { currentPage.current = ""; }; }, [key]);
  const navigate = useNavigate();
  const [page, step, proposalId] = hash.slice(1).split("/");
  const create = page === "create";
  const feedId = !create && page || undefined;
  const [revision, refresh] = useState(0);
  const [rows, setRows] = useState<ClassifiedsSource[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    setRows(null); setError("");
    if (!create) listClassifieds(feedId).then(sources => { if (current) setRows(sources); })
      .catch(err => { if (current) setError(errorMessage(err) || "The request failed."); });
    return () => { current = false; };
  }, [feedId, create, revision]);
  const source = rows?.find(row => row.feed_id === feedId);
  const pendingKey = "classifieds-proposal/" + feedId;
  const pending = source?.review_proposal_id || sessionStorage.getItem(pendingKey);
  const feed = feeds.find(row => row.id === feedId);
  const go = (hash: string) => { if (currentPage.current === key) navigate({ search, hash }); };
  const changed = () => { refresh(n => n + 1); onChange(); };
  async function changeSource(action: () => Promise<unknown>, remove = false) {
    setBusy(true); setError("");
    try { await action(); if (remove) go(""); changed(); }
    catch (err) { setError(errorMessage(err) || "The request failed."); }
    finally { setBusy(false); }
  }
  const view = step === "setup" ? "setup" : "details";
  return <SettingsSectionBody className="space-y-3 text-sm">
    {error && <p role="alert">{error} <Button variant="link" onClick={() => refresh(n => n + 1)}>Reload</Button></p>}
    {create ? <CreateSource onCreated={created => { onChange(); go("#" + created.feed_id); }} />
      : rows === null ? !error && <p role="status">Loading classifieds…</p>
      : !feedId ? rows.length ? <ul className="space-y-1">{rows.map(row => <li key={row.feed_id} className="flex items-center gap-2 rounded-lg px-3 py-2.5 transition-colors hover:bg-secondary/50">
        <span aria-hidden="true">🏷️</span>
        <div className="min-w-0 flex-1">
          <SettingsLink {...manage} hash={"#" + row.feed_id} className="text-sm font-medium underline">{row.title}</SettingsLink>
          <p className="truncate text-xs text-muted-foreground">{count(row)}</p>
        </div>
        <Badge variant="secondary">{statuses[row.status]}</Badge>
      </li>)}</ul> : <p className="py-8 text-center text-muted-foreground">No classifieds sources yet.</p>
      : !source ? <p role="alert">Classifieds source unavailable.</p> : <>
        <div className="flex items-center gap-2"><h2 className="font-sans text-sm font-medium">{source.title}</h2><Badge variant="secondary">{statuses[source.status]}</Badge></div>
        <Tabs value={view} activationMode="manual" onValueChange={next => go("#" + source.feed_id +
          (next === "setup" ? "/setup" + (pending ? "/" + encodeURIComponent(pending) : "") : ""))}>
          <TabsList aria-label="Classifieds source views">
            <TabsTrigger value="details">Details</TabsTrigger>
            <TabsTrigger value="setup">Review &amp; activate</TabsTrigger>
          </TabsList>
          <TabsContent value="setup">
            <ClassifiedsSetup key={source.feed_id} source={source} url={feed?.url} proposalId={proposalId}
              review={id => {
                if (id) sessionStorage.setItem(pendingKey, id); else sessionStorage.removeItem(pendingKey);
                go("#" + source.feed_id + "/setup" + (id ? "/" + encodeURIComponent(id) : ""));
              }}
              onActivated={() => { sessionStorage.removeItem(pendingKey); go("#" + source.feed_id); changed(); }} />
          </TabsContent>
          <TabsContent value="details" className="space-y-3">
            {source.inbound_address && <div className="max-w-lg">Inbound address<SourceAddress address={source.inbound_address} /></div>}
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
              {source.category && <><dt>Category</dt><dd>{source.category}</dd></>}
              {source.kind === "email" && <><dt>Accepted sender</dt><dd>{source.accepted_sender || "Unspecified"}</dd></>}
              <dt>Records</dt><dd>{source.record_count}</dd>
              <dt>Last delivery</dt><dd>{source.last_delivery_at ? new Date(source.last_delivery_at).toLocaleString() : "None yet"}</dd>
            </dl>
            {source.status === "paused" && !source.feed_paused && <p className="text-muted-foreground">Processing is paused on the adapter binding or definition.</p>}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" asChild><Link to={{ search: "?" + new URLSearchParams({ feed: source.feed_id, listings: "1" }) }}>Open Listings</Link></Button>
              <Button size="sm" variant="outline" disabled={busy || (source.status === "paused" && !source.feed_paused)}
                onClick={() => changeSource(() => patchExtractionConfig(source.feed_id, { paused: source.status !== "paused" }))}>{source.status === "paused" ? "Resume" : "Pause"}</Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => {
                if (confirm(`Permanently delete "${source.title}" and all its stored history? This cannot be undone.`)) void changeSource(() => deleteFeed(source.feed_id), true);
              }}>Delete</Button>
            </div>
          </TabsContent>
        </Tabs>
      </>}
  </SettingsSectionBody>;
}
