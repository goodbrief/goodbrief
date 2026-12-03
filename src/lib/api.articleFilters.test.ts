import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/lib/http', () => ({ http: { get: mocks.get } }));
vi.mock('@/lib/firebase-auth', () => ({ getCurrentUser: vi.fn() }));
import { fetchArticles } from './api';

beforeEach(() => { mocks.get.mockReset(); mocks.get.mockResolvedValue([]); });
describe('shared article feed filters', () => {
  it.each(['story', 'podcast', 'newsletter', 'agent_news', 'youtube', 'publication', 'rss', 'x'])(
    'retains %s source scope when filtering by tags and paginating', async feedType => {
      await fetchArticles({ feedType, tagIds: ['one', 'two'], offset: 50, limit: 50 });
      expect(mocks.get).toHaveBeenCalledWith('/api/articles', expect.objectContaining({
        query: expect.objectContaining({ feed_type: feedType, tag_ids: ['one', 'two'], offset: 50, limit: 50, light: true }),
      }));
      expect(mocks.get.mock.calls[0][1].query.exclude_hidden).toBeUndefined();
    },
  );
  it('preserves category and hidden-feed exclusions alongside tags', async () => {
    await fetchArticles({ category: 'News', excludeHidden: true, tagId: 'tag' });
    expect(mocks.get.mock.calls[0][1].query).toMatchObject({ category: 'News', exclude_hidden: true, tag_ids: ['tag'] });
  });
});
