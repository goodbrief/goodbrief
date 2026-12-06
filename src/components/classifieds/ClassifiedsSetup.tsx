import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { fetchArticles } from "@/lib/api";
import { activateClassifieds, getProposal, modelClassifieds, testProposal, type ClassifiedsSource, type ReviewedProposal } from "@/lib/classifiedsApi";
import { errorMessage } from "@/lib/errorMessage";
import { http } from "@/lib/http";
import type { ArticleRow } from "@/types/apiRows";
import type { Article } from "@/types/rss";
import type { PreviewInput } from "../../../api/src/adapterEngine/types";
import { listingCardFields } from "../../../api/src/adapterEngine/listing/fields";
import { ListingPreview } from "../adapters/ListingPreview";
import { Button } from "../ui/button";
import { Form } from "../ui/form";
import { Input } from "../ui/input";
import { OptionSelect } from "../ui/select";
import { Textarea } from "../ui/textarea";

type Sample = { sender: string; subject: string; url: string; body: string };

function SampleForm({ source, url, submit }: {
  source: ClassifiedsSource; url?: string; submit: (positive: PreviewInput, negative: PreviewInput) => Promise<void>;
}) {
  const email = source.kind === "email";
  const feedId = source.feed_id;
  const form = useForm<{ positive: Sample; negative: Sample }>({ defaultValues: { positive: { url }, negative: { url } } });
  const [selected, setSelected] = useState({ positive: "", negative: "" });
  const [loading, setLoading] = useState(false);
  const [offset, setOffset] = useState(0);
  const [articles, setArticles] = useState<Article[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!email) return;
    let current = true;
    setMore(false);
    fetchArticles({ feedId, offset, limit: 25 }).then(rows => {
      if (!current) return;
      setMore(rows.length === 25);
      const emails = rows.filter(row => row.contentSource === "newsletter");
      setArticles(previous => [...(previous ?? []), ...emails]);
      if (!offset && !emails.length) setSelected({ positive: "manual", negative: "manual" });
    }).catch(err => {
      if (!current) return;
      setError(errorMessage(err) || "The request failed.");
      if (!offset) {
        setArticles([]);
        setSelected({ positive: "manual", negative: "manual" });
      }
    });
    return () => { current = false; };
  }, [email, feedId, offset]);

  async function choose(group: keyof typeof selected, id: string) {
    setError("");
    setLoading(true);
    try {
      const article = id && id !== "manual" ? await http.get<ArticleRow>("/api/articles/" + encodeURIComponent(id)) : null;
      if (article && (article.feed_id !== feedId || article.content_source !== "newsletter")) throw new Error("Email unavailable.");
      form.setValue(`${group}.subject`, article?.title ?? "");
      form.setValue(`${group}.body`, article?.content ?? "");
      setSelected(previous => ({ ...previous, [group]: id }));
    } catch (err) {
      setError(errorMessage(err) || "The request failed.");
    } finally {
      setLoading(false);
    }
  }
  const sample = ({ body, subject, sender, url }: Sample): PreviewInput => email
    ? { kind: "newsletter", sender, subject, body } : { kind: "crawler", url, body };
  const choices: [string, string][] = [["", "Choose an email"], ["manual", "Enter manually"], ...(articles ?? []).map((a): [string, string] => [a.id, a.title])];
  return <Form {...form}><form className="max-w-lg space-y-3" onSubmit={form.handleSubmit(async data => {
    if (!loading) await submit(sample(data.positive), sample(data.negative));
  })}>
    <fieldset disabled={loading || form.formState.isSubmitting} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        {(["positive", "negative"] as const).map(group => {
          const label = group === "positive" ? "Listing sample" : "Non-listing sample";
          const id = selected[group];
          const fields = <div className="space-y-2">
            {email && <label className="block">Subject<Input required maxLength={1024} {...form.register(`${group}.subject`)} /></label>}
            <label className="block">{email ? "Email body" : "Recorded page"}<Textarea required maxLength={131072} {...form.register(`${group}.body`)} /></label>
          </div>;
          return <fieldset key={group} className="min-w-0 space-y-2">
            <legend className="text-sm font-medium">{label}</legend>
            {email ? <>
              {!!articles?.length && <OptionSelect label={label + " stored email"} choices={choices}
                value={id} onChange={value => void choose(group, value)} />}
              {id && <label className="block">Sender<Input required type="email" maxLength={256} {...form.register(`${group}.sender`)} /></label>}
            </> : <label className="block">Sample URL<Input required type="url" {...form.register(`${group}.url`)} /></label>}
            {email && !id ? null : email && id !== "manual" ? <details key={id}>
              <summary className="cursor-pointer text-sm">Edit subject and body</summary>{fields}
            </details> : fields}
          </fieldset>;
        })}
      </div>
      {email && articles === null && <p role="status">Loading stored emails…</p>}
      {more && <Button type="button" size="sm" variant="link" onClick={() => setOffset(n => n + 25)}>Load older emails</Button>}
      {error && <p role="alert">{error}</p>}
      <p className="text-xs text-muted-foreground">Generate and test sends both samples to your configured model.</p>
      <Button type="submit" size="sm" disabled={email && (!selected.positive || !selected.negative)}>{form.formState.isSubmitting ? "Testing…" : "Generate and test"}</Button>
    </fieldset>
  </form></Form>;
}

export default function ClassifiedsSetup({ source, url, proposalId, review, onActivated }: {
  source: ClassifiedsSource; url?: string; proposalId?: string; review: (id: string) => void; onActivated: () => void;
}) {
  const email = source.kind === "email";
  const [proposal, setProposal] = useState<ReviewedProposal | null>(null);
  const [existing, setExisting] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [generation, reload] = useState(0);
  useEffect(() => {
    let current = true;
    setProposal(null);
    if (proposalId) getProposal(proposalId).then(result => { if (current) setProposal(result); })
      .catch(err => { if (current) setError(errorMessage(err) || "The request failed."); });
    return () => { current = false; };
  }, [proposalId, generation]);
  async function run(action: () => Promise<void>) {
    setError(""); setBusy(true);
    try { await action(); }
    catch (err) { setError(errorMessage(err) || "The request failed."); }
    finally { setBusy(false); }
  }
  const tested = proposal?.proposalId === proposalId ? proposal : null;
  const result = tested?.result;
  const listing = tested?.candidate.view?.listing;
  const matches = tested && tested.candidate.kind === (email ? "newsletter" : "crawler") &&
    (!source.binding || source.binding.definition_id === tested.definitionId);
  const current = matches && !tested.superseded && !tested.confirmedVersionId;
  return <div className="space-y-3">
    {error && <p role="alert">{error}</p>}
    {proposalId ? !tested ? error
      ? <Button size="sm" variant="outline" onClick={() => { setError(""); review(""); }}>Choose another sample or proposal</Button>
      : <p role="status">Loading proposal…</p> : <>
      <p>{tested.candidate.name}</p>
      {!result && <p role="status">This proposal has no saved test result.</p>}
      {!current && <p role="alert">This proposal is stale, confirmed, or incompatible with this source.</p>}
      {result && <>
        <p role="status">{result.passed ? "Test passed" : "Test failed"} · {result.positive.reduce((n, r) => n + r.items.length, 0)} cards found</p>
        {email && <p>Accepted sender: {tested.candidate.match?.senderAddress || tested.candidate.match?.senderDomain || "Unspecified"}</p>}
        <p>Fields: {tested.candidate.fields?.filter(f => f.display !== false).map(f => f.name).join(", ") || "None"}</p>
        {[...result.positive, ...result.negative].map((r, i) => !r.passed && <p key={i} role="alert">Sample {i + 1}: {r.outcome}. {r.warnings.join(" ")} {r.rejected.map(row => row.reason).join(" ")}</p>)}
        {listing ? <ListingPreview viewDefinition={listing} records={result.positive.flatMap(r => r.items.map(row => listingCardFields(row, listing.card.price)))}
          deps={{ now: tested.sampleTime, timeZone: "UTC", fields: tested.candidate.fields }} /> : <p role="alert">The proposal needs a listing view.</p>}
      </>}
      <div className="flex flex-wrap gap-2">
        {!result?.passed && <Button size="sm" disabled={busy || !current} onClick={() => run(async () => { await testProposal(proposalId); reload(n => n + 1); })}>Test proposal</Button>}
        {result?.passed && listing && <p className="w-full text-xs text-muted-foreground">Activation publishes each delivery as an issue and excludes it from search.</p>}
        {result?.passed && listing && <Button size="sm" disabled={busy || !current} onClick={() => run(async () => {
          await activateClassifieds(source.feed_id, tested); onActivated();
        })}>Activate</Button>}
        <Button size="sm" variant="outline" disabled={busy} onClick={() => { setError(""); review(""); }}>New sample</Button>
      </div>
    </> : <>
      <SampleForm source={source} url={url} submit={(positive, negative) => run(async () => {
        const { proposalId: id } = await modelClassifieds(source, positive, negative);
        try { await testProposal(id); } finally { review(id); }
      })} />
      <details><summary className="cursor-pointer text-sm">Review an existing proposal</summary>
      <form className="max-w-lg space-y-2" onSubmit={e => { e.preventDefault(); review(existing.trim()); }}>
        <label className="block">Existing proposal ID<Input required pattern="[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}" value={existing} onChange={e => setExisting(e.target.value)} /></label>
        <Button size="sm" variant="outline" disabled={busy}>Review proposal</Button>
      </form></details>
    </>}
  </div>;
}
