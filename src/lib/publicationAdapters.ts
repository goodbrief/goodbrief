import { http } from "@/lib/http";

export type PublicationAdapterId = "swissquote" | "pdf_feed" | "manual_upload";

export interface PublicationAdapterDescriptor {
  id: PublicationAdapterId;
  label: string;
  description: string;
  sourceKind: "website_archive" | "rss_atom" | "manual_upload";
  discoverable: boolean;
  supportsAutomaticSync: boolean;
  capabilities: string[];
  defaultTitle?: string;
  defaultCategory?: string;
  defaultPrompt?: string;
  recommendedInitialIssueLimit: number;
  presetUrl?: string;
}

let cached: PublicationAdapterDescriptor[] | null = null;

export async function fetchPublicationAdapters(): Promise<PublicationAdapterDescriptor[]> {
  if (cached) return cached;
  const response = await http.get<{ adapters: PublicationAdapterDescriptor[] }>("/api/publications/adapters");
  cached = response.adapters || [];
  return cached;
}

export function publicationAdapterById(adapters: PublicationAdapterDescriptor[], id: unknown): PublicationAdapterDescriptor | undefined {
  return adapters.find((adapter) => adapter.id === id);
}
