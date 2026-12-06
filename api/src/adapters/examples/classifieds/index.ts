import type { FeatureAdapter } from "../../types.js";
import { getPool } from "../../../lib/db.js";
import { processNextIssue, subtype } from "./worker.js";

export const classifieds: FeatureAdapter = {
  newsletter: {
    subtype, icon: "🏷️", sourceLabel: "classifieds newsletters", libraryLabel: "listing articles",
    toolHelp: "Use feed_subtype=listing_bulletin for plain-text listing newsletters.",
  },
  contentRoutes(router, { requireCron }) {
    router.post("/classifieds/process-next", requireCron, async c =>
      c.json(await processNextIssue(getPool())));
  },
  library: [{
    resource: {
      kind: "classified_listing", description: "Articles from your classifieds newsletters.",
      scopes: ["articles:read"], from: "articles r JOIN feeds f ON f.id=r.feed_id AND f.user_id=$1",
      guard: "f.feed_type='newsletter' AND f.feed_subtype='listing_bulletin'",
      fields: "r.id AS article_id,r.title,r.content,r.published_at", title: "r.title",
      parents: { article_id: "r.id", feed_id: "f.id" }, searchable: false,
    },
    searchColumns: [],
  }],
};
