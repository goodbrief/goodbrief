import { http } from "@/lib/http";

export interface FeedAdapterDescriptor {
  id: string;
  label: string;
  feedType: string;
  feedSubtype?: string;
  excludesFeedSubtypes?: string[];
  description: string;
  automaticSync: boolean;
}

let cached: FeedAdapterDescriptor[] | null = null;

export async function fetchFeedAdapters(): Promise<FeedAdapterDescriptor[]> {
  if (cached) return cached;
  const response = await http.get<{ adapters: FeedAdapterDescriptor[] }>("/api/feeds/adapters");
  cached = response.adapters || [];
  return cached;
}
