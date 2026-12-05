import type { EditionPreview } from "@/lib/recapModulesApi";

export default function Preview({ preview }: { preview: EditionPreview }) {
  return <section aria-label="Edition preview" className="min-w-0 space-y-3 border-t py-4">
    <h3 className="font-semibold">Edition preview</h3>
    <h4 className="text-sm font-medium">Composed system prompt</h4>
    <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-3 text-xs">{preview.system_prompt}</pre>
    <h4 className="text-sm font-medium">Prompt diff vs saved</h4>
    <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-3 text-xs">{preview.prompt_diff_vs_saved || "No changes."}</pre>
    <h4 className="text-sm font-medium">Module matches</h4>
    <ul className="space-y-1 text-sm">{preview.modules.map(m => <li key={m.key}><strong>{m.key}</strong> · {m.matched_count} matched{m.sample_titles?.length > 0 && <p className="break-words text-xs text-muted-foreground">{m.sample_titles.join(" · ")}</p>}</li>)}</ul>
  </section>;
}
