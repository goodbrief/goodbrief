import { http } from "./http";
import type { Definition, PreviewInput, PreviewResult } from "../../api/src/adapterEngine/types";

export interface ClassifiedsSource {
  feed_id: string;
  title: string;
  category: string;
  kind: "email" | "crawl";
  status: "needs_setup" | "shadow" | "active" | "paused";
  binding: { definition_id: string; version: number; paused: boolean } | null;
  feed_paused: boolean;
  review_proposal_id: string | null;
  inbound_address: string | null;
  accepted_sender: string | null;
  listing_count: number;
  last_delivery_at: string | null;
}
export async function listClassifieds(feedId?: string) {
  const sources: ClassifiedsSource[] = [];
  let cursor: string | undefined;
  do {
    const page = await http.get<{ sources: ClassifiedsSource[]; next_cursor: string | null }>("/api/classifieds",
      { query: { limit: 100, feed_id: feedId, cursor } });
    sources.push(...page.sources);
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  return sources;
}
export function createClassifieds(input: { title: string; category?: string; kind: ClassifiedsSource["kind"]; url?: string }) {
  return http.post<ClassifiedsSource>("/api/classifieds", input, { retry: false });
}

const authoring = "/api/adapter-authoring";
type SampleResult = Pick<PreviewResult, "items" | "rejected" | "warnings"> & { outcome: string; passed: boolean };
export interface ReviewedProposal {
  proposalId: string; definitionId: string; baseRevision: number; candidateDigest: string; fixtureDigest: string;
  sampleTime: number; candidate: Definition; result: { positive: SampleResult[]; negative: SampleResult[]; passed: boolean } | null; superseded: boolean; confirmedVersionId: string | null;
}
export function getProposal(id: string) {
  return http.get<ReviewedProposal>(authoring + "/proposals/" + encodeURIComponent(id));
}
export function modelClassifieds(source: ClassifiedsSource, positive: PreviewInput, negative: PreviewInput) {
  return http.post<{ proposalId: string }>(authoring + "/model", {
    view: "listing", samples: { positive: [positive], negative: [negative] }, definitionId: source.binding?.definition_id,
    baseRevision: source.binding?.version ?? 0,
  }, { retry: false });
}
export function testProposal(proposalId: string) {
  return http.post(authoring + "/test", { proposalId }, { retry: false });
}
export async function activateClassifieds(feedId: string, proposal: ReviewedProposal) {
  const { proposalId, baseRevision, candidateDigest, fixtureDigest } = proposal;
  const intent = { proposalId, baseRevision, candidateDigest, fixtureDigest, operation: "confirm",
    binding: { feedId, mode: "active", publishMode: "issue", includeInSearch: false } };
  const { receipt } = await http.post<{ receipt: string }>(authoring + "/receipts", intent, { retry: false });
  await http.post(authoring + "/confirm", { intent, receipt }, { retry: false });
}
