import type { AdapterRecordStore, RecordPageQuery, ReprocessRequest, StoredAdapterRecord } from "../recordService.js";

export const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
export const owner = "fixture-owner";
export const other = "other-owner";
const time = "2026-01-01T00:00:00.000001Z";

export function record(n: number, user = owner, feed = 1, binding = 11) {
  return {
    id: id(n), feed_id: id(feed), binding_id: id(binding), owner_id: user, created_at: time,
    title: "Workshop listing", summary: "A bulletin entry", internal_note: "fixture-internal",
  };
}

export class MemoryRecordStore implements AdapterRecordStore {
  feeds = new Map([[id(1), owner], [id(2), other], [id(3), owner]]);
  bindings = new Map([
    [id(11), { owner, feed: id(1) }], [id(12), { owner: other, feed: id(2) }],
    [id(13), { owner, feed: id(3) }],
  ]);
  records = [record(21), record(22), record(23, other, 2, 12), record(24, owner, 3, 13)];
  requests = new Map<string, ReprocessRequest>();

  private owned(user: string, row: ReturnType<typeof record>): StoredAdapterRecord | null {
    const feedOwner = this.feeds.get(row.feed_id);
    const binding = this.bindings.get(row.binding_id);
    if (row.owner_id !== user || feedOwner !== user || binding?.owner !== user || binding.feed !== row.feed_id) return null;
    return { ...row, feed_owner_id: feedOwner, binding_owner_id: binding.owner };
  }

  private page(user: string, query: RecordPageQuery, q?: string) {
    const { feedId, after, take } = query;
    if (feedId && this.feeds.get(feedId) !== user) return null;
    const rows = this.records.map(row => this.owned(user, row)).filter(row => row !== null)
      .filter(row => !feedId || row.feed_id === feedId)
      .filter(row => !q || [row.title, row.summary].some(value => value.toLowerCase().includes(q.toLowerCase())))
      .filter(row => !after || row.created_at < after.created_at || (row.created_at === after.created_at && row.id < after.id));
    rows.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
    return rows.slice(0, take);
  }

  async listRecords(user: string, query: RecordPageQuery) { return this.page(user, query); }
  async searchRecords(user: string, query: RecordPageQuery, q: string) { return this.page(user, query, q); }

  async getRecord(user: string, recordId: string) {
    const row = this.records.find(item => item.id === recordId);
    return row ? this.owned(user, row) : null;
  }

  async requestReprocess(user: string, request: ReprocessRequest) {
    const binding = this.bindings.get(request.binding_id);
    if (this.feeds.get(request.feed_id) !== user || binding?.owner !== user || binding.feed !== request.feed_id) {
      return "not_found" as const;
    }
    const key = JSON.stringify([user, request.request_id]);
    const previous = this.requests.get(key);
    if (previous && (previous.feed_id !== request.feed_id || previous.binding_id !== request.binding_id)) return "conflict" as const;
    if (!previous) this.requests.set(key, request);
    return "accepted" as const;
  }
}
